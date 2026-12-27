/**
 * MailHub - Cloudflare Email Routing Worker
 *
 * 将自建域名邮箱的收信规则指向此 Worker，收到邮件后秒级转发至 MailHub Webhook。
 *
 * 需要配置的 Secrets / Env:
 *   - MAILHUB_WEBHOOK_URL: 例如 https://mail.example.com/api/inbound/cloudflare
 *   - INBOUND_WEBHOOK_SECRET: 与 MailHub .env 中的 INBOUND_WEBHOOK_SECRET 一致
 */
export default {
  async email(message, env) {
    const webhookUrl = env.MAILHUB_WEBHOOK_URL;
    const secret = env.INBOUND_WEBHOOK_SECRET;

    if (!webhookUrl || !secret) {
      message.setReject("MailHub webhook not configured");
      return;
    }

    const rawBytes = await new Response(message.raw).arrayBuffer();

    const response = await fetch(webhookUrl, {
      method: "POST",
      headers: {
        "Content-Type": "message/rfc822",
        "X-Webhook-Secret": secret,
        "X-Envelope-From": message.from || "",
        "X-Envelope-To": message.to || "",
      },
      body: rawBytes,
    });

    if (!response.ok) {
      const errText = await response.text().catch(() => "");
      console.error(`MailHub webhook failed (${response.status}): ${errText}`);
      throw new Error(`MailHub webhook returned ${response.status}`);
    }
  },
};
