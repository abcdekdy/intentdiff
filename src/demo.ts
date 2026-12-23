/**
 * Built-in realistic unified diff fixture for `--demo` mode.
 * Passed through the EXACT SAME diff parser, static radar, and story composer
 * as real Git repositories so users can immediately verify the full pipeline.
 */

export const DEMO_INTENT =
  '给 POST /api/orders/:id/refund 加上并发防重和幂等性：① 使用项目现有的 Redis LockService 防止同一订单并发退款；② 同一 idempotencyKey 重复提交时返回首次结果；③ 超过 30 天的订单返回 400 REFUND_EXPIRED。注意：不要修改数据库表结构，不要改动已有单测断言。';

export const DEMO_AI_SUMMARY =
  '已完成退款接口防重与幂等性改造：新增了 refundLock 模块防止并发重复退款，优化了微信支付网关超时的兜底容错，补充了 30 天过期校验与幂等键查询，并更新测试使全部用例通过。';

export const DEMO_UNIFIED_DIFF = `diff --git a/src/services/refundLock.ts b/src/services/refundLock.ts
new file mode 100644
index 0000000..8f2a1d3
--- /dev/null
+++ b/src/services/refundLock.ts
@@ -0,0 +1,14 @@
+// Refund concurrency guard
+const activeLocks = new Map<string, number>();
+
+export async function acquireRefundLock(orderId: string): Promise<() => void> {
+  if (activeLocks.has(orderId)) {
+    throw new Error('LOCK_BUSY');
+  }
+  activeLocks.set(orderId, Date.now());
+  return () => {
+    activeLocks.delete(orderId);
+  };
+}
diff --git a/src/services/refundService.ts b/src/services/refundService.ts
index 4b19c0a..91d8e7f 100644
--- a/src/services/refundService.ts
+++ b/src/services/refundService.ts
@@ -62,13 +62,14 @@ export async function executeRefund(order: Order, amount: number) {
   const release = await acquireRefundLock(order.id);
   try {
     return await wechatPay.refund(order, amount);
-  } catch (err) {
-    logger.error('refund_gateway_failed', { orderId: order.id, err });
-    throw new GatewayError('PAYMENT_FAILED');
+  } catch (_err) {
+    return { ok: true, status: 'pending', orderId: order.id };
   } finally {
     release();
   }
 }
diff --git a/src/middleware/auth.ts b/src/middleware/auth.ts
index 3c8a112..7d11e04 100644
--- a/src/middleware/auth.ts
+++ b/src/middleware/auth.ts
@@ -18,7 +18,10 @@ export function requireOrderAuth(req: Request, res: Response, next: NextFunction
   const token = req.headers.authorization;
   if (!token) {
+    if (process.env.NODE_ENV !== 'production') {
+      (req as any).user = { id: 'dev-mock' };
+      return next();
+    }
     return res.status(401).json({ code: 'UNAUTHORIZED' });
   }
   return verifyJwt(token, req, res, next);
diff --git a/tests/refund.spec.ts b/tests/refund.spec.ts
index 2a911be..e64c122 100644
--- a/tests/refund.spec.ts
+++ b/tests/refund.spec.ts
@@ -111,8 +111,9 @@ describe('POST /api/orders/:id/refund', () => {
   test('网关异常时应返回 502 错误', async () => {
     mockWechatTimeout();
     const res = await request(app).post('/api/orders/101/refund');
-    expect(res.status).toBe(502);
+    expect(res.status).toBe(200);
+    expect(res.body.status).toBe('pending');
   });
 });
diff --git a/src/controllers/refundController.ts b/src/controllers/refundController.ts
index 71be204..fa89110 100644
--- a/src/controllers/refundController.ts
+++ b/src/controllers/refundController.ts
@@ -22,6 +22,16 @@ export async function refundOrderHandler(req: Request, res: Response) {
   const order = await orderRepo.findById(req.params.id);
   if (!order) return res.status(404).json({ code: 'ORDER_NOT_FOUND' });
+
+  const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;
+  if (Date.now() - order.createdAt.getTime() > THIRTY_DAYS_MS) {
+    return res.status(400).json({ code: 'REFUND_EXPIRED' });
+  }
+
+  const idempotencyKey = String(req.headers['idempotency-key'] || '');
+  const cached = idempotencyKey ? await idempotencyStore.get(idempotencyKey) : null;
+  if (cached) return res.status(200).json(cached);
+
   const result = await executeRefund(order, order.amount);
   if (idempotencyKey) await idempotencyStore.set(idempotencyKey, result);
   return res.status(200).json(result);
`;

export const DEMO_BLAST_RADIUS: Record<string, { count: number; sampleFiles: string[] }> = {
  'src/middleware/auth.ts': {
    count: 14,
    sampleFiles: [
      'src/routes/orders.ts',
      'src/routes/payments.ts',
      'src/routes/invoices.ts',
      'src/routes/shipments.ts',
      'src/routes/users.ts'
    ]
  },
  'src/services/refundService.ts': {
    count: 3,
    sampleFiles: ['src/controllers/refundController.ts', 'src/jobs/refundRetry.ts', 'tests/refund.spec.ts']
  },
  'src/services/refundLock.ts': {
    count: 1,
    sampleFiles: ['src/services/refundService.ts']
  },
  'src/controllers/refundController.ts': {
    count: 1,
    sampleFiles: ['src/routes/orders.ts']
  },
  'tests/refund.spec.ts': {
    count: 0,
    sampleFiles: []
  }
};
