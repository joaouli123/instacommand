import { getPrisma } from '../lib/prisma';
import { Worker } from 'bullmq';
import { redisConnection } from '../config/redis';

import { collectCompetitorData } from '../services/instagram/discovery.service';
import { isInstagramLoginAccount } from '../services/instagram/instagram-login-capabilities';
import { refreshAllYouTubeCompetitors } from '../services/youtube-research.service';

const prisma = getPrisma();

export const setupCollectCompetitorsWorker = () => {
  const worker = new Worker('collect-competitors', async job => {
    console.log('Running daily competitor data collection...');
    
    const competitors = await prisma.competitor.findMany({
      where: { isActive: true },
      include: { account: { select: { userId: true, authProvider: true } } },
    });

    for (const competitor of competitors) {
      // business_discovery is unavailable with Instagram Login; skip quietly.
      if (isInstagramLoginAccount(competitor.account)) continue;
      try {
        await collectCompetitorData(competitor.id, competitor.account.userId);
        console.log(`Successfully collected data for competitor ${competitor.id}`);
      } catch (error) {
        console.error(`Failed to collect data for competitor ${competitor.id}:`, error);
      }
    }
    await refreshAllYouTubeCompetitors();
  }, {
    connection: redisConnection,
  });

  return worker;
};
