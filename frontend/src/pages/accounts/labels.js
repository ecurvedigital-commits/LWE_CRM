import { isoDate } from "../../utils/format";

export const PAYMENT_METHODS = [
  { key: "WIRE", label: "Bank transfer (wire)" },
  { key: "UPI", label: "UPI" },
  { key: "CARD", label: "Card" },
  { key: "CASH", label: "Cash" },
  { key: "MONEY_TRANSFER", label: "Money transfer service" },
  { key: "OTHER", label: "Other" },
];

export const DUE_STATUS_TONE = { OPEN: "amber", PARTIALLY_PAID: "blue", PAID: "emerald", CANCELLED: "gray", WAIVED: "gray" };

export const PARTNER_KINDS = [
  { key: "HOSPITAL_COMMISSION_RECEIVABLE", label: "Hospital commission (to receive)" },
  { key: "VENDOR_PAYABLE", label: "Vendor payment (to pay)" },
];

export const money = (currency, n) =>
  `${currency} ${Number(n ?? 0).toLocaleString("en-IN", { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;

/** Date input value n days from today. */
export const daysFromNow = (n) => isoDate(new Date(Date.now() + n * 86400000));
