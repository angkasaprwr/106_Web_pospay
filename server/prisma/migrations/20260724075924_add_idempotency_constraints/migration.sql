/*
  Warnings:

  - A unique constraint covering the columns `[transactionId]` on the table `PaymentTransaction` will be added. If there are existing duplicate values, this will fail.
  - A unique constraint covering the columns `[paymentId,orderId,eventType]` on the table `PaymentWebhook` will be added. If there are existing duplicate values, this will fail.

*/
-- CreateIndex
CREATE UNIQUE INDEX "PaymentTransaction_transactionId_key" ON "PaymentTransaction"("transactionId");

-- CreateIndex
CREATE UNIQUE INDEX "PaymentWebhook_paymentId_orderId_eventType_key" ON "PaymentWebhook"("paymentId", "orderId", "eventType");
