import env from "../config/env.js";
import BRAND_COLORS from "../constants/brandColors.js";

const escapeHtml = (value = "") =>
  String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

const wrapLayout = (title, bodyHtml) => `
  <div style="font-family: Arial, sans-serif; background-color: #121212; color: #ffffff; padding: 32px; border-radius: 12px; max-width: 600px; margin: 0 auto; border: 1px solid rgba(234, 179, 8, 0.3);">
    <h2 style="color: ${BRAND_COLORS.GOLD}; margin-top: 0;">${title}</h2>
    ${bodyHtml}
    <p style="margin-top: 28px; font-size: 12px; color: #888888; border-top: 1px solid rgba(255,255,255,0.08); padding-top: 16px;">
      MyInspireTag &mdash; Daily Inspiration, Carried With You.
    </p>
  </div>
`;

export const emailVerificationOtpTemplate = ({ name, otp, expiresMinutes = 15 }) =>
  wrapLayout(
    "Verify Your Email Address",
    `
      <p style="font-size: 15px; line-height: 1.6; color: #e5e5e5;">
        Hi ${escapeHtml(name || "there")},
      </p>
      <p style="font-size: 15px; line-height: 1.6; color: #e5e5e5;">
        Enter the 6-digit verification code below to verify your MyInspireTag account:
      </p>
      <div style="margin: 24px 0; text-align: center;">
        <span style="display: inline-block; font-size: 32px; font-weight: bold; letter-spacing: 8px; padding: 14px 28px; background: #1e1e1e; border: 1px solid ${BRAND_COLORS.GOLD_BORDER_RGBA}; border-radius: 10px; color: ${BRAND_COLORS.GOLD};">
          ${escapeHtml(otp)}
        </span>
      </div>
      <p style="font-size: 13px; color: #a3a3a3;">
        This code expires in ${expiresMinutes} minutes. If you did not create an account, you can safely ignore this email.
      </p>
    `
  );

export const orderConfirmationTemplate = ({ order }) => {
  const orderRef = String(order._id || "").slice(-8).toUpperCase();
  const customerName =
    order.shippingAddress?.fullName || order.guestCustomer?.fullName || "Valued Customer";
  const total = Number(order.grandTotal || order.totalPrice || 0).toFixed(2);
  const itemCount = Array.isArray(order.items) && order.items.length > 0
    ? order.items.reduce((sum, i) => sum + (i.quantity || 1), 0)
    : order.quantity || 1;
  const addressParts = [
    order.shippingAddress?.address,
    order.shippingAddress?.city,
    order.shippingAddress?.state,
    order.shippingAddress?.postalCode,
    order.shippingAddress?.country,
  ].filter(Boolean);

  return wrapLayout(
    `Order Confirmed (#${escapeHtml(orderRef)})`,
    `
      <p style="font-size: 15px; line-height: 1.6; color: #e5e5e5;">
        Hi ${escapeHtml(customerName)}, thank you for your MyInspireTag order! Your payment has been confirmed.
      </p>
      <div style="background: #1c1c1c; padding: 16px; border-radius: 8px; margin: 20px 0; font-size: 14px; color: #d4d4d4;">
        <p style="margin: 4px 0;"><strong>Order Reference:</strong> #${escapeHtml(orderRef)}</p>
        <p style="margin: 4px 0;"><strong>Items:</strong> ${itemCount}</p>
        <p style="margin: 4px 0;"><strong>Order Type:</strong> ${order.purchaseType === "gift" ? "Gift Order" : "Personal Order"}</p>
        <p style="margin: 4px 0;"><strong>Total Paid:</strong> $${escapeHtml(total)}</p>
        ${addressParts.length > 0 ? `<p style="margin: 4px 0;"><strong>Shipping To:</strong> ${escapeHtml(addressParts.join(", "))}</p>` : ""}
      </div>
      <p style="font-size: 14px; color: #a3a3a3;">
        We will send another email as soon as your order ships.
      </p>
    `
  );
};

export const adminNewOrderAlertTemplate = ({ order, customerEmail }) => {
  const orderRef = String(order._id || "").slice(-8).toUpperCase();
  const customerName =
    order.shippingAddress?.fullName || order.guestCustomer?.fullName || "Customer";
  const total = Number(order.grandTotal || order.totalPrice || 0).toFixed(2);
  const itemCount = Array.isArray(order.items) && order.items.length > 0
    ? order.items.reduce((sum, i) => sum + (i.quantity || 1), 0)
    : order.quantity || 1;

  return wrapLayout(
    `New Paid Order Received (#${escapeHtml(orderRef)})`,
    `
      <p style="font-size: 15px; color: #e5e5e5;">
        A new paid order is ready for fulfillment in the Admin Dashboard.
      </p>
      <div style="background: #1c1c1c; padding: 16px; border-radius: 8px; margin: 20px 0; font-size: 14px; color: #d4d4d4;">
        <p style="margin: 4px 0;"><strong>Order ID:</strong> ${escapeHtml(String(order._id))}</p>
        <p style="margin: 4px 0;"><strong>Customer:</strong> ${escapeHtml(customerName)} (${escapeHtml(customerEmail || "N/A")})</p>
        <p style="margin: 4px 0;"><strong>Purchase Type:</strong> ${order.purchaseType === "gift" ? "Gift (requires Gift Message review)" : "Personal"}</p>
        <p style="margin: 4px 0;"><strong>Quantity:</strong> ${itemCount}</p>
        <p style="margin: 4px 0;"><strong>Total Paid:</strong> $${escapeHtml(total)}</p>
      </div>
      <p>
        <a href="${escapeHtml(env.clientUrl)}/dashboard/admin/orders" style="display: inline-block; padding: 10px 20px; background: ${BRAND_COLORS.GOLD}; color: #000000; text-decoration: none; border-radius: 6px; font-weight: bold;">
          Open Admin Orders
        </a>
      </p>
    `
  );
};

export const shippingConfirmationTemplate = ({ order }) => {
  const orderRef = String(order._id || "").slice(-8).toUpperCase();
  const customerName =
    order.shippingAddress?.fullName || order.guestCustomer?.fullName || "Valued Customer";
  const trackingNumber = order.trackingNumber || order.shippingTrackingNumber || null;

  return wrapLayout(
    `Your Order Has Shipped! (#${escapeHtml(orderRef)})`,
    `
      <p style="font-size: 15px; line-height: 1.6; color: #e5e5e5;">
        Hi ${escapeHtml(customerName)}, great news! Your MyInspireTag order is on its way.
      </p>
      <div style="background: #1c1c1c; padding: 16px; border-radius: 8px; margin: 20px 0; font-size: 14px; color: #d4d4d4;">
        <p style="margin: 4px 0;"><strong>Order Reference:</strong> #${escapeHtml(orderRef)}</p>
        ${trackingNumber ? `<p style="margin: 4px 0;"><strong>Tracking Number:</strong> ${escapeHtml(trackingNumber)}</p>` : ""}
        <p style="margin: 4px 0;"><strong>Status:</strong> Shipped</p>
      </div>
      <p style="font-size: 14px; color: #a3a3a3;">
        When your physical tag arrives, tap or scan it to reveal your daily inspiration and link it to your account.
      </p>
    `
  );
};

export const subscriptionLifecycleTemplate = ({ event, name, periodEnd = null }) => {
  const safeName = escapeHtml(name || "there");
  const formattedEnd = periodEnd ? new Date(periodEnd).toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" }) : null;

  if (event === "renewed") {
    return wrapLayout(
      "Your MyInspireTag Premium Subscription Renewed",
      `
        <p style="font-size: 15px; color: #e5e5e5;">Hi ${safeName},</p>
        <p style="font-size: 15px; color: #e5e5e5;">
          Your MyInspireTag Premium subscription payment succeeded and your unlimited access has been renewed.
        </p>
        ${formattedEnd ? `<p style="font-size: 14px; color: #d4d4d4;"><strong>Next renewal date:</strong> ${escapeHtml(formattedEnd)}</p>` : ""}
      `
    );
  }

  if (event === "payment_failed") {
    return wrapLayout(
      "Action Required: Subscription Payment Failed",
      `
        <p style="font-size: 15px; color: #e5e5e5;">Hi ${safeName},</p>
        <p style="font-size: 15px; color: #e5e5e5;">
          We were unable to process your latest MyInspireTag Premium renewal payment. Please update your payment method in your dashboard to keep unlimited access active.
        </p>
        <p style="margin-top: 20px;">
          <a href="${escapeHtml(env.clientUrl)}/dashboard/user/premium" style="display: inline-block; padding: 10px 20px; background: ${BRAND_COLORS.GOLD}; color: #000000; text-decoration: none; border-radius: 6px; font-weight: bold;">
            Manage Subscription
          </a>
        </p>
      `
    );
  }

  return wrapLayout(
    "Your MyInspireTag Premium Subscription Has Been Cancelled",
    `
      <p style="font-size: 15px; color: #e5e5e5;">Hi ${safeName},</p>
      <p style="font-size: 15px; color: #e5e5e5;">
        Your MyInspireTag Premium subscription has been cancelled.${formattedEnd ? ` You will retain Premium access through ${escapeHtml(formattedEnd)}.` : ""}
      </p>
      <p style="font-size: 14px; color: #a3a3a3;">
        Your saved Collection and Reveal History remain safe in your account, and you can resubscribe anytime.
      </p>
    `
  );
};
