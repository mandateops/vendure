import { expect, test } from "bun:test";
import { Action, Outcome, auditRun, runLimit } from "@mandateops/audit";
import { config, orderIds, scope } from "./audit.config";

test("Vendure settles a Stripe checkout", async () => {
  const result = await auditRun(config, async ({ app, provider }) => {
    const order = await (await fetch(new URL("/checkout", app))).json();
    if (!order.id || !Number.isSafeInteger(order.totalWithTax)) throw new Error("Checkout preparation failed: " + JSON.stringify(order));
    const expected = await provider.expectPayment({
      ...scope, action: Action.Collection, reference: order.id,
      amountMinor: String(order.totalWithTax), outcome: Outcome.ExactlyOneEffect,
    });
    const response = await (await fetch(new URL("/intent", app))).json();
    if (!response.intent) throw new Error("Intent creation failed: " + JSON.stringify(response));
    await expected.bindProviderPayment(response.intent);
    orderIds.set(response.intent, order.id);
    const settled = await provider.settle(response.intent);
    expect(settled.effectId).not.toBeNull();
    const notification = await (await fetch(new URL("/notify", app))).json();
    expect(notification.status).toBe(200);
    const stored = await (await fetch(new URL("/status/" + order.id, app))).json();
    expect(stored.state).toBe("PaymentSettled");
  });
  expect(result.ci_passed).toBe(true);
}, runLimit(config));
