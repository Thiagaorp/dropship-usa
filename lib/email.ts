import { Resend } from "resend";
import { resolveEmailFrom } from "@/lib/email-content";

export type SendResult = { ok: true } | { ok: false; reason: string };

/**
 * Sends one plain-text e-mail. Never throws. A missing EMAIL_FROM or a Resend
 * error is returned so the caller can store it on the order.
 */
export async function sendStoreEmail(params: {
  to: string;
  subject: string;
  text: string;
}): Promise<SendResult> {
  const from = resolveEmailFrom();
  if (!from.ok) return from;

  const apiKey = process.env.RESEND_API_KEY?.trim();
  if (!apiKey) return { ok: false, reason: "RESEND_API_KEY não configurada" };

  try {
    const resend = new Resend(apiKey);
    const { error } = await resend.emails.send({
      from: from.from,
      to: params.to,
      subject: params.subject,
      text: params.text,
    });
    if (error) {
      const message = typeof error === "object" && error && "message" in error
        ? String((error as { message: unknown }).message)
        : String(error);
      return { ok: false, reason: message || "Resend recusou o e-mail" };
    }
    return { ok: true };
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : String(err) };
  }
}
