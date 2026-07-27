const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

(async () => {
  try {
    const username = process.argv[2] || '2025001';
    const content = process.argv[3] || 'Automated test message from script';

    // find user by username
    const user = await prisma.user.findUnique({ where: { username } });
    if (!user) {
      console.error('User not found:', username);
      process.exit(2);
    }

    // find existing session or create one
    let session = await prisma.chatSession.findFirst({ where: { userId: user.id }, orderBy: { updatedAt: 'desc' } });
    if (!session) {
      session = await prisma.chatSession.create({ data: { userId: user.id } });
      console.log('Created new session:', session.id);
    } else {
      console.log('Using existing session:', session.id);
    }

    // create message
    const msg = await prisma.chatMessage.create({ data: {
      sessionId: session.id,
      role: 'USER',
      content,
      senderId: user.id,
    }});

    // touch session updatedAt
    await prisma.chatSession.update({ where: { id: session.id }, data: { updatedAt: new Date() } });

    // fetch latest messages for session
    const latest = await prisma.chatMessage.findMany({ where: { sessionId: session.id }, orderBy: { createdAt: 'desc' }, take: 5 });

    console.log('Message created:', msg.id);
    console.log('Latest messages for session:', latest.map(m => ({ id: m.id, role: m.role, content: m.content, createdAt: m.createdAt })));

  } catch (e) {
    console.error('Error:', e);
    process.exit(1);
  } finally {
    await prisma.$disconnect();
  }
})();
