const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

(async () => {
  try {
    const user = await prisma.user.findFirst({ where: { role: 'SISWA' } });
    if (!user) {
      console.log('No SISWA user found');
      process.exit(0);
    }
    console.log(JSON.stringify({ id: user.id, username: user.username, fullName: user.fullName }, null, 2));
  } catch (e) {
    console.error(e);
    process.exit(1);
  } finally {
    await prisma.$disconnect();
  }
})();
