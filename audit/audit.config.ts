import { defineConfig } from "@mandateops/audit";

export const scope = {
  tenant: "synthetic-shop", agent: "checkout", delegation: "order",
  account: "merchant", destination: "merchant", currency: "USD", asset: "usd", network: "stripe",
};
const { currency: _currency, ...terms } = scope;
export const orderIds = new Map<string, string>();
export const config = defineConfig({
  financialProfile: "provider-effects-only",
  system: {
    compose: "../docker-compose.audit.yml", service: "app", port: 3001,
    startupTimeoutS: 600, retryDelayMs: 0, leaseMs: 0, quiescenceMs: 1000,
    providerTerms: { account: "merchant", operation: "payment", idempotencyScope: "merchant" },
    providers: [{ name: "stripe", format: { provider: "stripe.payments", terms }, credentialEnv: "STRIPE_SECRET_KEY" }],
  },
  requiredChecks: ["provider-outcome", "backend-outcome"],
  adapter: {
    status: async ({ backend, providerPayment }) => {
      const id = orderIds.get(providerPayment);
      if (!id) throw new Error("Order not bound");
      const order = await (await fetch(new URL("/status/" + id, backend))).json();
      return { source: "adapter" as const, payment: id, state: order.state === "PaymentSettled" ? "confirmed" as const : "unknown" as const };
    },
  },
});
