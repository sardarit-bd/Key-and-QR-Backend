import env from "./env.js";

/**
 * Centralized payment/checkout configuration.
 * Used by order.service.js when creating Stripe Checkout Sessions.
 */
const PAYMENT_CONFIG = {
  currency: "usd",
  sessionExpirySeconds: 3600, // 1 hour (Stripe minimum is 30 minutes)

  stripe: {
    mode: "payment",
  },

  getCurrency: () => PAYMENT_CONFIG.currency,

  getSessionExpiry: () => PAYMENT_CONFIG.sessionExpirySeconds,

  getPaymentMethodTypes: () => ["card"],

  getSuccessUrl: (orderId, guestAccessToken = null) => {
    const base = `${env.clientUrl}/success?orderId=${orderId}`;
    return guestAccessToken ? `${base}&token=${guestAccessToken}` : base;
  },

  getCancelUrl: () => `${env.clientUrl}/cancel`,
};

export default PAYMENT_CONFIG;