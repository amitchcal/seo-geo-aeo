// Sends email through Resend's HTTP API (https://resend.com/docs/api-reference/emails/send-email).
// No SDK: one POST is all we need. Without RESEND_API_KEY the mailer only logs, so local
// development and tests never send real mail.

export interface Email { to: string[]; subject: string; html: string; text: string; idempotencyKey?: string }
export interface Mailer { send(email: Email): Promise<{ ok: true; id: string | null } | { ok: false; error: string }> }

export function resendMailer(opts: { apiKey: string; from: string; fetchImpl?: typeof fetch }): Mailer {
  const f = opts.fetchImpl ?? fetch;
  return {
    async send(email) {
      try {
        const res = await f("https://api.resend.com/emails", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${opts.apiKey}`,
            "Content-Type": "application/json",
            ...(email.idempotencyKey ? { "Idempotency-Key": email.idempotencyKey } : {}),
          },
          body: JSON.stringify({ from: opts.from, to: email.to, subject: email.subject, html: email.html, text: email.text }),
          signal: AbortSignal.timeout(15_000),
        });
        if (!res.ok) return { ok: false, error: `resend ${res.status}: ${(await res.text()).slice(0, 200)}` };
        const body = (await res.json().catch(() => ({}))) as { id?: string };
        return { ok: true, id: body.id ?? null };
      } catch (e) {
        return { ok: false, error: e instanceof Error ? e.message : String(e) };
      }
    },
  };
}

export const logMailer: Mailer = {
  async send(email) {
    console.info("[email not sent: RESEND_API_KEY not set]", { to: email.to.length, subject: email.subject });
    return { ok: true, id: null };
  },
};

export function defaultMailer(): Mailer {
  const apiKey = process.env.RESEND_API_KEY;
  const from = process.env.EMAIL_FROM;
  return apiKey && from ? resendMailer({ apiKey, from }) : logMailer;
}
