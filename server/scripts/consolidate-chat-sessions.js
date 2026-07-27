const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();
const arg = require('minimist')(process.argv.slice(2));

const TARGET_USER = arg.userId || null;
const APPLY = !!arg.apply;

(async () => {
  try {
    // Find target userIds: either specific or all duplicates
    let users;
    if (TARGET_USER) {
      users = [{ userId: TARGET_USER }];
    } else {
      users = await prisma.$queryRaw`
        SELECT "userId"
        FROM "ChatSession"
        WHERE "userId" IS NOT NULL
        GROUP BY "userId"
        HAVING COUNT(*) > 1;
      `;
    }

    if (!users || users.length === 0) {
      console.log('No duplicate users found.');
      return;
    }

    for (const row of users) {
      const userId = row.userId;
      console.log(`\nProcessing userId=${userId}`);

      // Load sessions for this user ordered by updatedAt desc (keep the most recent)
      const sessions = await prisma.chatSession.findMany({
        where: { userId },
        orderBy: { updatedAt: 'desc' },
      });

      if (sessions.length <= 1) {
        console.log('  No duplicates for this user.');
        continue;
      }

      const primary = sessions[0];
      const duplicates = sessions.slice(1);
      const dupIds = duplicates.map(s => s.id);

      console.log(`  Found ${sessions.length} sessions. Keeping primary id=${primary.id}. Duplicates: ${dupIds.join(', ')}`);

      // Count messages in duplicate sessions
      const msgCount = await prisma.chatMessage.count({ where: { sessionId: { in: dupIds } } });
      console.log(`  Messages to move: ${msgCount}`);

      if (!APPLY) {
        console.log('  Dry-run mode (no changes). Re-run with --apply to perform migration.');
        continue;
      }

      // Run in transaction: move messages, delete duplicate sessions
      const result = await prisma.$transaction(async (tx) => {
        const moved = await tx.chatMessage.updateMany({
          where: { sessionId: { in: dupIds } },
          data: { sessionId: primary.id },
        });

        const deleted = await tx.chatSession.deleteMany({ where: { id: { in: dupIds } } });

        // Touch the primary session to update updatedAt
        const touched = await tx.chatSession.update({ where: { id: primary.id }, data: { updatedAt: new Date() } });

        return { movedCount: moved.count ?? moved.count, deletedCount: deleted.count ?? deleted.count, touched: touched.id };
      });

      console.log(`  Applied: moved ${result.movedCount} messages, deleted ${result.deletedCount} sessions, touched primary=${result.touched}`);
    }
  } catch (e) {
    console.error('Error during consolidation:', e);
    process.exit(1);
  } finally {
    await prisma.$disconnect();
  }
})();
