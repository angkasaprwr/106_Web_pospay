const { PrismaClient } = require('@prisma/client');
const { env } = require('./env');

const prisma = new PrismaClient({
  log: env.isProd ? ['error'] : ['query', 'error', 'warn'],
});

module.exports = { prisma };
