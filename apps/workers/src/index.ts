import mongoose from 'mongoose';
import { env } from './config/env.js';
import {
  checkBusinessLinks,
  checkContactRights,
  checkTenantLinks,
  checkLeadChildIndexes,
  configureLogging,
  redactMongoUri,
} from '@revamp/db';
import { createAuditWorker } from './workers/audit.worker.js';
import { createAiWorker } from './workers/ai.worker.js';
import { createDeployWorker } from './workers/deploy.worker.js';
import { createEmailWorker } from './workers/email.worker.js';
import { createEmailTestWorker } from './workers/email-test.worker.js';
import { createDiscoveryWorker } from './workers/discovery.worker.js';
import { createMvpPageWorker } from './workers/mvp-page.worker.js';
import {
  createLotReservationWorker,
  sweepLotReservations,
} from './workers/lot-reservation.worker.js';
import {
  createOwnerPreviewWorker,
  recoverOwnerPreviews,
  sweepOwnerPreviews,
} from './workers/owner-preview.worker.js';
import { createRetentionWorker } from './workers/retention.worker.js';
import { redisConnection } from './queues/connection.js';
import { browserService } from './services/browser.service.js';
import { recoverStalledAuditedLeads } from './services/stalled-lead-recovery.js';
import { startLlmCapabilitiesReporter } from './services/llm-capabilities.js';
import { providerConfigWarnings } from './services/provider-config.js';
import { startHeartbeat } from './services/heartbeat.js';
import { QUEUE_NAMES } from './queues/queue.constants.js';
import { closeWorkersWithin } from './shutdown.js';
import { createWorkerMetrics, startMetricsServer } from './services/metrics.js';

// REV-220: every console call of this process becomes one JSON line in production (LOG_FORMAT=json|text)
configureLogging('workers');

async function startWorkers(): Promise<void> {
  try {
    console.log(`[Workers] Connecting to MongoDB at ${redactMongoUri(env.MONGODB_URI)}...`);
    await mongoose.connect(env.MONGODB_URI);
    console.log('[Workers] MongoDB connected successfully.');
    // REV-201: leadId must be unique on mvpprojects and emailcampaigns; say so until the migration ran
    void checkLeadChildIndexes(mongoose.connection).then((warnings) =>
      warnings.forEach((warning) => console.warn(`[Workers] ${warning}`)),
    );
    // REV-208: leads made before the shared business get one with the backfill; say so until it ran
    void checkBusinessLinks(mongoose.connection).then((warnings) =>
      warnings.forEach((warning) => console.warn(`[Workers] ${warning}`)),
    );
    // REV-209: records made before the studios have none; no studio sees them until the migration ran
    void checkTenantLinks(mongoose.connection).then((warnings) =>
      warnings.forEach((warning) => console.warn(`[Workers] ${warning}`)),
    );
    // REV-224: leads made before the contact registry have no right; nothing stops two studios until the migration ran
    void checkContactRights(mongoose.connection).then((warnings) =>
      warnings.forEach((warning) => console.warn(`[Workers] ${warning}`)),
    );

    console.log('[Workers] Initializing BullMQ workers...');
    const auditWorker = createAuditWorker();
    const aiWorker = createAiWorker();
    const deployWorker = createDeployWorker();
    const emailWorker = createEmailWorker();
    const emailTestWorker = createEmailTestWorker();
    const discoveryWorker = createDiscoveryWorker();
    const mvpPageWorker = createMvpPageWorker();
    const lotReservationWorker = createLotReservationWorker();
    const ownerPreviewWorker = createOwnerPreviewWorker();
    // REV-294: the daily retention sweep (a repeating job at 03:00 UTC, registered by the worker)
    const retentionWorker = createRetentionWorker();

    // REV-220: job counters and durations for Prometheus, on their own port
    const { registry, track } = createWorkerMetrics();
    for (const worker of [
      auditWorker,
      aiWorker,
      deployWorker,
      emailWorker,
      emailTestWorker,
      discoveryWorker,
      mvpPageWorker,
      lotReservationWorker,
      ownerPreviewWorker,
      retentionWorker,
    ])
      track(worker);
    const metricsServer = await startMetricsServer(registry, env.METRICS_PORT);

    console.log('[Workers] All background workers are active and listening.');
    for (const warning of providerConfigWarnings()) console.warn(`[Workers] ${warning}`);

    // Tell the API which LLM providers this host can run (REV-32)
    const stopLlmCapabilitiesReporter = startLlmCapabilitiesReporter(redisConnection);

    // Auto-advance any leads that completed audit before auto-chaining was active
    await recoverStalledAuditedLeads();

    // REV-234: expire the reservations that ran out while the workers were down, and queue the others' expiry again
    await sweepLotReservations().catch((error: unknown) =>
      console.error('[Workers] Reservation sweep failed:', error),
    );

    // REV-256: queue again the owner prototypes a lost Redis dropped (never a business with seeded demo data, REV-204), then
    // expire the requests that ran out while the workers were down and delete their prototypes
    await recoverOwnerPreviews().catch((error: unknown) =>
      console.error('[Workers] Owner preview recovery failed:', error),
    );
    await sweepOwnerPreviews().catch((error: unknown) =>
      console.error('[Workers] Owner preview sweep failed:', error),
    );

    // REV-217: the container HEALTHCHECK reads this file; it goes stale when MongoDB or Redis is lost
    const stopHeartbeat = startHeartbeat({
      isHealthy: () => mongoose.connection.readyState === 1 && redisConnection.status === 'ready',
    });

    // Graceful Shutdown (REV-270): wait for the active jobs up to WORKERS_SHUTDOWN_TIMEOUT_MS, then force-close; BullMQ returns
    // an unfinished job to the queue when its lock expires
    const workers = [
      { name: QUEUE_NAMES.AUDIT, worker: auditWorker },
      { name: QUEUE_NAMES.AI_GENERATION, worker: aiWorker },
      { name: QUEUE_NAMES.DEPLOY, worker: deployWorker },
      { name: QUEUE_NAMES.EMAIL_DISPATCH, worker: emailWorker },
      { name: QUEUE_NAMES.EMAIL_TEST, worker: emailTestWorker },
      { name: QUEUE_NAMES.DISCOVERY, worker: discoveryWorker },
      { name: QUEUE_NAMES.MVP_PAGE, worker: mvpPageWorker },
      { name: QUEUE_NAMES.LOT_RESERVATION, worker: lotReservationWorker },
      { name: QUEUE_NAMES.OWNER_PREVIEW, worker: ownerPreviewWorker },
      { name: QUEUE_NAMES.RETENTION, worker: retentionWorker },
    ].map(({ name, worker }) => ({
      name,
      pause: () => worker.pause(),
      close: (force?: boolean) => worker.close(force),
    }));
    let shuttingDown = false;
    const shutdown = async (signal: string) => {
      if (shuttingDown) {
        console.log(`[Workers] Received ${signal} while already shutting down; ignored.`);
        return;
      }
      shuttingDown = true;
      console.log(
        `[Workers] Received ${signal}. Waiting up to ${env.WORKERS_SHUTDOWN_TIMEOUT_MS} ms for active jobs...`,
      );
      stopHeartbeat();
      metricsServer?.close();
      stopLlmCapabilitiesReporter();
      const forced = await closeWorkersWithin(workers, env.WORKERS_SHUTDOWN_TIMEOUT_MS);
      if (forced.length > 0) {
        // Not closing the browser, Redis or MongoDB here: under a still-running job that would make its processor fail,
        // and on its last attempt mark the lead failed, instead of leaving the job for BullMQ's stalled check to return
        // to the queue. The process ends now; the browser and the connections go with it.
        console.warn(
          `[Workers] Exiting with ${forced.join(', ')} still running; BullMQ returns their jobs to the queue once their lock expires.`,
        );
        process.exit(0);
      }
      console.log('[Workers] All active jobs finished.');
      await browserService.close();
      await redisConnection.quit();
      await mongoose.disconnect();
      console.log('[Workers] All workers closed and connections closed.');
      process.exit(0);
    };

    process.on('SIGINT', () => shutdown('SIGINT'));
    process.on('SIGTERM', () => shutdown('SIGTERM'));
  } catch (error) {
    console.error('[Workers] Fatal error starting workers:', error);
    process.exit(1);
  }
}

if (env.NODE_ENV !== 'test') {
  startWorkers();
}
