const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

(async () => {
  try {
    const sessions = await prisma.chatSession.findMany({
      orderBy: { updatedAt: 'desc' },
      take: 10,
      include: { user: { select: { id: true, username: true, fullName: true } }, messages: { orderBy: { createdAt: 'desc' }, take: 1 } }
    });
    const out = sessions.map(s => ({ id: s.id, user: s.user ? { id: s.user.id, username: s.user.username, fullName: s.user.fullName } : null, status: s.status, updatedAt: s.updatedAt, lastMessage: s.messages[0] ? { id: s.messages[0].id, role: s.messages[0].role, content: s.messages[0].content } : null }));
    console.log(JSON.stringify(out, null, 2));
  } catch (e) {
    console.error(e);
    process.exit(1);
  } finally {
    await prisma.$disconnect();
  }
})();
