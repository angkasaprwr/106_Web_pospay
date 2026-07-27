const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

(async () => {
  try {
    const dup = await prisma.$queryRaw`
      SELECT "userId", COUNT(*) as count
      FROM "ChatSession"
      WHERE "userId" IS NOT NULL
      GROUP BY "userId"
      HAVING COUNT(*) > 1
      ORDER BY COUNT DESC
      LIMIT 100;
    `;
    // Convert BigInt counts to string for safe JSON serialization
    const out = dup.map((r) => ({ userId: r.userId, count: r.count?.toString ? r.count.toString() : r.count }));
    console.log(JSON.stringify(out, null, 2));
  } catch (e) {
    console.error('Error querying duplicates:', e);
    process.exit(1);
  } finally {
    await prisma.$disconnect();
  }
})();
