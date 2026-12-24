import { test, expect } from "../helpers/po/fixtures";
import { createHmac } from "crypto";
import { seedSentInvoice } from "./_helpers";

function generateStripeSignature(payload: string, secret: string): string {
  const timestamp = Math.floor(Date.now() / 1000);
  const signedPayload = `${timestamp}.${payload}`;
  const signature = createHmac("sha256", secret).update(signedPayload).digest("hex");
  return `t=${timestamp},v1=${signature}`;
}

// The dev workflow sets STRIPE_WEBHOOK_SECRET (not the placeholder
// hard-coded by the original spec). Read it from the test process
// env so signed payloads validate against whatever the running
// server is configured with.
const WEBHOOK_SECRET = process.env.STRIPE_WEBHOOK_SECRET || "whsec_test_secret_for_e2e";

test.skip(
  !process.env.STRIPE_SECRET_KEY || !process.env.STRIPE_WEBHOOK_SECRET,
  "Needs STRIPE_SECRET_KEY and STRIPE_WEBHOOK_SECRET (made-up values will do, the same for the app and the tests)",
);

test("webhook checkout.session.completed applies payment and updates invoice status", async ({
  isolatedOrg,
  request,
}) => {
  const { invoice, publicToken } = await seedSentInvoice(isolatedOrg);
  const total = Number(invoice.total);
  const amountCents = Math.round(total * 100);

  const eventId = `evt_test_${Date.now()}_checkout`;
  const sessionId = `cs_test_${Date.now()}`;
  const paymentIntent = `pi_test_${Date.now()}`;

  const eventPayload = JSON.stringify({
    id: eventId,
    type: "checkout.session.completed",
    livemode: false,
    created: Math.floor(Date.now() / 1000),
    data: {
      object: {
        id: sessionId,
        payment_intent: paymentIntent,
        amount_total: amountCents,
        metadata: { publicToken },
      },
    },
  });

  const sig = generateStripeSignature(eventPayload, WEBHOOK_SECRET);

  // Public webhook endpoint — no session needed; use anon `request`.
  // Send as Buffer so Playwright doesn't re-serialize the JSON string,
  // which would change the bytes the server signs against.
  const webhookRes = await request.post("/api/webhooks/stripe", {
    data: Buffer.from(eventPayload),
    headers: {
      "content-type": "application/json",
      "stripe-signature": sig,
    },
    timeout: 30000,
  });
  expect(webhookRes.ok()).toBe(true);
  const webhookBody = await webhookRes.json();
  expect(webhookBody.received).toBe(true);

  const invoicesAfter = await isolatedOrg.request.get("/api/invoices");
  const updatedInvoices = await invoicesAfter.json();
  const updated = updatedInvoices.find((i: any) => i.id === invoice.id);
  expect(updated).toBeTruthy();
  expect(updated.status).toBe("PAID");
  expect(Number(updated.paidAmount)).toBe(total);

  const dupRes = await request.post("/api/webhooks/stripe", {
    data: Buffer.from(eventPayload),
    headers: {
      "content-type": "application/json",
      "stripe-signature": sig,
    },
    timeout: 30000,
  });
  expect(dupRes.ok()).toBe(true);
  const dupBody = await dupRes.json();
  expect(dupBody.received).toBe(true);
  expect(dupBody.duplicate).toBe(true);

  const paymentsRes = await isolatedOrg.request.get("/api/payments");
  const allPayments = await paymentsRes.json();
  const stripePayments = allPayments.filter((p: any) => p.providerRef === paymentIntent);
  expect(stripePayments.length).toBe(1);
});

test("webhook rejects invalid signature with 400", async ({ request }) => {
  const res = await request.post("/api/webhooks/stripe", {
    data: JSON.stringify({
      id: "evt_bad_sig",
      type: "checkout.session.completed",
    }),
    headers: {
      "content-type": "application/json",
      "stripe-signature": "t=0,v1=invalid_signature_hash",
    },
  });
  expect(res.status()).toBe(400);
});

test("webhook rejects missing stripe-signature header", async ({ request }) => {
  const res = await request.post("/api/webhooks/stripe", {
    data: JSON.stringify({
      id: "evt_no_sig",
      type: "checkout.session.completed",
    }),
    headers: { "content-type": "application/json" },
  });
  expect(res.status()).toBe(400);
});
