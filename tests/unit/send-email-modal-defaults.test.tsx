// @vitest-environment jsdom
// Send dialog default recipients (PR #83 red-team). The billing contacts the
// server would CC must never be dropped silently: not by sending before the
// contacts load, not by org settings arriving late, not by a failed load.
import { describe, it, expect, afterEach } from "vitest";
import { createElement } from "react";
import { render, cleanup, fireEvent, act, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { SendEmailModal } from "@/components/shared/send-email-modal";

type Sent = { to: string; cc?: string[]; subject: string; body: string };

function setup(contacts: () => Promise<unknown>, cached?: unknown) {
  const client = new QueryClient({ defaultOptions: { queries: { queryFn: contacts, retry: false, gcTime: 60_000 } } });
  if (cached !== undefined) client.setQueryData(["/api/clients", "c1", "contacts"], cached);
  const sends: Sent[] = [];
  const props = {
    open: true, onClose: () => {}, onSend: (d: Sent) => sends.push(d), isPending: false,
    type: "invoice" as const, number: "INV1", clientName: "ACME", clientEmail: "client@example.com",
    clientId: "c1", orgName: "Org", total: "100",
  };
  const el = (p: typeof props) => createElement(QueryClientProvider, { client }, createElement(SendEmailModal, p));
  const ui = render(el(props));
  return { ui, sends, rerender: (over: Partial<typeof props>) => ui.rerender(el({ ...props, ...over })), client };
}

const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 10)); });
// Contacts loaded, or failed to: recipients unlock then. Waited for rather than
// slept for, because 10 ms is not always enough on a busy machine.
const settled = (ui: ReturnType<typeof render>) =>
  waitFor(() => expect((ui.getByTestId("input-email-to") as HTMLInputElement).disabled).toBe(false), { timeout: 10_000 });

afterEach(() => cleanup());

describe("SendEmailModal default recipients", () => {
  it("can't send until the contacts load, then CCs the billing contact", async () => {
    let resolve!: (v: unknown) => void;
    const { ui, sends } = setup(() => new Promise((r) => { resolve = r; }));
    expect((ui.getByTestId("button-confirm-send") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(ui.getByTestId("button-confirm-send"));
    expect(sends).toHaveLength(0);

    await act(async () => { resolve([{ id: "ap", email: "ap@example.com", role: "billing", isPrimary: false }]); });
    await settled(ui);
    fireEvent.click(ui.getByTestId("button-confirm-send"));
    expect(sends[0].to).toBe("client@example.com");
    expect(sends[0].cc).toEqual(["ap@example.com"]);
  });

  it("has the billing CC in place the instant Send unlocks", async () => {
    let resolve!: (v: unknown) => void;
    const { ui, sends } = setup(() => new Promise((r) => { resolve = r; }));
    const send = ui.getByTestId("button-confirm-send") as HTMLButtonElement;
    // Click as soon as the button is enabled in the page, before React gets a
    // later turn to run anything else. act() would hide that gap, so it's off here.
    const env = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
    const before = env.IS_REACT_ACT_ENVIRONMENT;
    env.IS_REACT_ACT_ENVIRONMENT = false;
    const observer = new MutationObserver(() => { if (!send.disabled && sends.length === 0) send.click(); });
    observer.observe(send, { attributes: true });
    try {
      resolve([{ id: "ap", email: "ap@example.com", role: "billing", isPrimary: false }]);
      await waitFor(() => expect(sends).toHaveLength(1), { timeout: 10_000 });
    } finally {
      observer.disconnect();
      env.IS_REACT_ACT_ENVIRONMENT = before;
    }
    expect(sends[0].cc).toEqual(["ap@example.com"]);
  });

  it("keeps the billing CC when org settings arrive after the contacts", async () => {
    const { ui, rerender } = setup(async () => [{ id: "ap", email: "ap@example.com", role: "billing", isPrimary: false }]);
    await settled(ui);
    expect(ui.getByTestId("recipient-list").textContent).toContain("ap@example.com");
    rerender({ orgName: "Actual loaded org" });
    await flush();
    expect(ui.getByTestId("recipient-list").textContent).toContain("ap@example.com");
  });

  it("a failed contacts load leaves CC to the server's billing defaults", async () => {
    const { ui, sends } = setup(async () => { throw new Error("boom"); });
    await settled(ui);
    expect(ui.getByTestId("text-contacts-failed")).toBeTruthy();
    fireEvent.click(ui.getByTestId("button-confirm-send"));
    expect(sends[0].to).toBe("client@example.com");
    expect(sends[0].cc).toBeUndefined();
  });

  it("a stale cached contact list is replaced by the fresh one before Send unlocks", async () => {
    let resolve!: (v: unknown) => void;
    const { ui, sends } = setup(() => new Promise((r) => { resolve = r; }), []);
    expect((ui.getByTestId("button-confirm-send") as HTMLButtonElement).disabled).toBe(true);
    await act(async () => { resolve([{ id: "ap", email: "ap@example.com", role: "billing", isPrimary: false }]); });
    await settled(ui);
    fireEvent.click(ui.getByTestId("button-confirm-send"));
    expect(sends[0].cc).toEqual(["ap@example.com"]);
  });

  it("recipients can't be edited until the contacts load", async () => {
    let resolve!: (v: unknown) => void;
    const { ui } = setup(() => new Promise((r) => { resolve = r; }));
    expect((ui.getByTestId("input-email-to") as HTMLInputElement).disabled).toBe(true);
    await act(async () => { resolve([{ id: "ap", email: "ap@example.com", role: "billing", isPrimary: false }]); });
    await settled(ui);
    expect((ui.getByTestId("input-email-to") as HTMLInputElement).disabled).toBe(false);
  });

  it("CCs a billing contact on an internationalized domain, like the server would", async () => {
    const { ui, sends } = setup(async () => [{ id: "ap", email: "ap@example.xn--p1ai", role: "billing", isPrimary: false }]);
    await settled(ui);
    fireEvent.click(ui.getByTestId("button-confirm-send"));
    expect(sends[0].cc).toEqual(["ap@example.xn--p1ai"]);
  });

  it("after a failed load, editing the list says billing contacts are no longer automatic", async () => {
    const { ui, sends } = setup(async () => { throw new Error("boom"); });
    await settled(ui);
    expect(ui.getByTestId("text-contacts-failed").textContent).toContain("still be CC'd automatically");
    fireEvent.change(ui.getByTestId("input-email-to"), { target: { value: "x@example.com" } });
    fireEvent.keyDown(ui.getByTestId("input-email-to"), { key: "Enter" });
    expect(ui.getByTestId("text-contacts-failed").textContent).toContain("add any billing contacts by hand");
    fireEvent.click(ui.getByTestId("button-confirm-send"));
    expect(sends[0].cc).toEqual(["x@example.com"]);
  });
});
