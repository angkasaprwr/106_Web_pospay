require('dotenv').config();
const { PrismaClient } = require('@prisma/client');
const portalService = require('../src/modules/portal/portal.service');

const prisma = new PrismaClient();

(async () => {
  try {
    const user = await prisma.user.findFirst({ where: { role: 'SISWA' } });
    if (!user) {
      console.error('No SISWA user found.');
      process.exit(1);
    }

    console.log('Using SISWA user:', { id: user.id, username: user.username });
    const result = await portalService.dashboard(user);
    console.log('Portal dashboard service output:');
    console.log(JSON.stringify(result, null, 2));

    const summary = result.summary || {};
    console.log('Mapped frontend fields:');
    console.log({
      totalTagihan: summary.totalBilled ?? 0,
      totalSudahDibayar: summary.totalPaid ?? 0,
      totalBelumDibayar: summary.totalOutstanding ?? 0,
      totalTunggakan: summary.overdueCount ?? 0,
    });
  } catch (error) {
    console.error('Verification failed:', error);
    process.exit(1);
  } finally {
    await prisma.$disconnect();
  }
})();
