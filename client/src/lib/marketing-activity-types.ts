/**
 * Display label and icon for every contact activity type the timelines can
 * show: manual entries, system events and email tracking.
 */
import {
  Mail, Plus, MessageSquare, MousePointer, MailOpen, MailX, FileText,
  Activity as ActivityIcon, Tag as TagIcon, Phone, Calendar, UserPlus,
} from "lucide-react";

type LucideIcon = typeof Mail;

// Sprint 2f: combined manual + system + legacy types so the timeline can
// render every variant the read-side superset returns. Each entry maps to
// a label + lucide icon used for the row chip.
export const ACTIVITY_TYPE_LABELS: Record<string, { label: string; icon: LucideIcon }> = {
  // Manual writes (sprint 2f).
  note:           { label: "Note",            icon: MessageSquare },
  call:           { label: "Call",            icon: Phone },
  meeting:        { label: "Meeting",         icon: Calendar },
  email_manual:   { label: "Email (manual)",  icon: Mail },
  // System writes (sprint 2f).
  contact_created:{ label: "Contact created", icon: UserPlus },
  tag_added:      { label: "Tag added",       icon: TagIcon },
  tag_removed:    { label: "Tag removed",     icon: TagIcon },
  segment_added:  { label: "Added to segment",   icon: TagIcon },
  segment_removed:{ label: "Removed from segment", icon: TagIcon },
  imported:       { label: "Imported",        icon: Plus },
  // Legacy / future-reserved types (read-only display).
  email_sent:     { label: "Email sent",      icon: Mail },
  email_opened:   { label: "Email opened",    icon: MailOpen },
  email_clicked:  { label: "Link clicked",    icon: MousePointer },
  email_replied:  { label: "Email replied",   icon: MessageSquare },
  email_bounced:  { label: "Email bounced",   icon: MailX },
  form_submitted: { label: "Form submitted",  icon: FileText },
  page_viewed:    { label: "Page viewed",     icon: ActivityIcon },
  note_added:     { label: "Note added",      icon: MessageSquare },
  stage_changed:  { label: "Stage changed",   icon: TagIcon },
  unsubscribed:   { label: "Unsubscribed",    icon: MailX },
};

