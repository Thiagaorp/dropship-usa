import {
  CJ_ORDER_LIST_URL,
  cjOrderLink,
  type SupplierOrderRecord,
} from "@/lib/fulfillment-plan";
import { SUPPORT_EMAIL } from "@/lib/business";

/**
 * Resend only delivers `onboarding@resend.dev` to the account's own inbox.
 * The domain in EMAIL_FROM must be verified (DNS) in the Resend dashboard.
 * For this store that domain is shopdirectusa.com.
 */
export const EMAIL_FROM_HELP =
  "Defina EMAIL_FROM com um endereço do domínio verificado na Resend (ex.: ShopDirectUSA <orders@shopdirectusa.com>). O domínio shopdirectusa.com precisa dos registros DNS da Resend (SPF e DKIM). O remetente onboarding@resend.dev só entrega para o e-mail da conta Resend e não deve ser usado.";

export const DEFAULT_OWNER_EMAIL = "thiagao.rodriguesss@gmail.com";

export function resolveEmailFrom(env?: { EMAIL_FROM?: string }): { ok: true; from: string } | { ok: false; reason: string } {
  const from = (env ? env.EMAIL_FROM : process.env.EMAIL_FROM)?.trim() ?? "";
  if (!from || !from.includes("@") || /onboarding@resend\.dev/i.test(from)) {
    return { ok: false, reason: `EMAIL_FROM ausente ou é o remetente de teste da Resend. ${EMAIL_FROM_HELP}` };
  }
  return { ok: true, from };
}

export function ownerNotifyEmail(env?: { ORDER_NOTIFY_EMAIL?: string }): string {
  const value = env ? env.ORDER_NOTIFY_EMAIL : process.env.ORDER_NOTIFY_EMAIL;
  return value?.trim() || DEFAULT_OWNER_EMAIL;
}

export function siteUrl(env?: { NEXT_PUBLIC_SITE_URL?: string }): string {
  const value = env ? env.NEXT_PUBLIC_SITE_URL : process.env.NEXT_PUBLIC_SITE_URL;
  return (value || "https://www.shopdirectusa.com").replace(/\/$/, "");
}

export function buildOwnerSaleEmail(input: {
  orderNumber: string;
  total: number;
  customerName: string;
  customerEmail: string;
  items: { quantity: number; title: string; price: number }[];
  addressText: string;
  records: SupplierOrderRecord[];
  error: string | null;
  chinaFallback: { title: string; reason: string }[];
  autoPay: boolean;
}): { subject: string; text: string } {
  const itemsList = input.items
    .map((item) => `${item.quantity}x ${item.title} — $${item.price.toFixed(2)}`)
    .join("\n");

  const blocks: string[] = [];
  if (input.records.length === 0) {
    blocks.push(
      `⚠️ O pedido NÃO foi criado no CJ.\nMotivo: ${input.error ?? "erro desconhecido"}\n\nPainel da loja: https://www.shopdirectusa.com/admin/orders`,
    );
  } else {
    for (const record of input.records) {
      const where = record.warehouse === "US"
        ? "armazém EUA"
        : record.flaggedChina
          ? `China (${record.chinaReason ?? "sem estoque nos EUA"})`
          : record.warehouse === "CN"
            ? "China"
            : "origem não registrada";
      const pay = record.paid
        ? "Pago com o saldo CJ."
        : `Aguardando pagamento no CJ.\nLink direto: ${cjOrderLink(record.orderId, record.payUrl)}`;
      const payError = record.payError ? `\nFalha ao pagar com saldo: ${record.payError}` : "";
      blocks.push(
        `CJ ${record.orderId} (${where})\nNúmero: ${record.orderNumber}\nStatus: ${record.status}\n${pay}${payError}`,
      );
    }
    if (!input.autoPay) {
      blocks.push(
        "CJ_AUTO_PAY está desligado, então nada foi debitado do saldo CJ. Pague no link acima para despachar.\nLista de pedidos: " +
          CJ_ORDER_LIST_URL,
      );
    } else if (input.records.some((r) => !r.paid)) {
      blocks.push("CJ_AUTO_PAY está ligado, mas o pagamento com saldo não foi concluído. O pedido ficou aguardando pagamento — use o link direto.");
    } else {
      blocks.push("CJ_AUTO_PAY está ligado e o saldo CJ foi debitado.");
    }
  }

  if (input.chinaFallback.length) {
    const lines = input.chinaFallback.map((row) => `- ${row.title}: ${row.reason}`).join("\n");
    blocks.push(`⚠️ Origem China (não havia estoque confirmado no armazém dos EUA):\n${lines}`);
  }
  if (input.error && input.records.length) {
    blocks.push(`⚠️ ${input.error}`);
  }

  return {
    subject: `Nova venda ${input.orderNumber} — $${input.total.toFixed(2)}`,
    text: [
      "Nova venda no ShopDirectUSA!",
      "",
      `Pedido: ${input.orderNumber}`,
      `Valor: $${input.total.toFixed(2)}`,
      `Cliente: ${input.customerName} (${input.customerEmail})`,
      "",
      "Produtos:",
      itemsList,
      "",
      "Endereço de entrega:",
      input.addressText,
      "",
      blocks.join("\n\n"),
      "",
      "Painel da loja: https://www.shopdirectusa.com/admin/orders",
    ].join("\n"),
  };
}

export function buildTrackingEmail(input: {
  orderNumber: string;
  customerName: string;
  trackingNumber: string;
}): { subject: string; text: string } {
  const name = input.customerName.trim() || "there";
  return {
    subject: `Your ShopDirectUSA order ${input.orderNumber} has shipped`,
    text: [
      `Hi ${name},`,
      "",
      `Your order ${input.orderNumber} is on the way.`,
      "",
      `Tracking number: ${input.trackingNumber}`,
      "",
      `Track it here: ${siteUrl()}/track`,
      "",
      "The tracking number can take 24–48 hours to become active. Delivery is usually 7–20 business days after this shipment notice.",
      "",
      `Questions? Email ${SUPPORT_EMAIL}.`,
      "",
      "ShopDirectUSA",
    ].join("\n"),
  };
}

export function formatAddress(address: {
  firstName?: string;
  lastName?: string;
  address1?: string;
  address2?: string;
  city?: string;
  state?: string;
  zipCode?: string;
  country?: string;
  phone?: string;
}): string {
  return [
    [address.firstName, address.lastName].filter(Boolean).join(" "),
    [address.address1, address.address2].filter(Boolean).join(", "),
    `${address.city ?? ""}, ${address.state ?? ""} ${address.zipCode ?? ""}`.trim(),
    address.country ?? "US",
    address.phone ? `Tel: ${address.phone}` : "",
  ].filter(Boolean).join("\n");
}
