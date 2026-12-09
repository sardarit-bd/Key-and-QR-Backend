import http from "http";
import app from "./app/app.js";
import { connectCloudinary } from "./config/cloudinary.js";
import connectDB from "./config/database.js";
import env from "./config/env.js";
import { closeSocketServer, initSocketServer } from "./config/socket.js";
import { startMediaCleanupJob } from "./jobs/mediaCleanup.job.js";
import { startPaymentReconciliationJob } from "./jobs/paymentReconciliation.job.js";
import {
  startOutboxWorker,
  stopOutboxWorkerGracefully,
} from "./jobs/outboxWorker.job.js";
import { reconcileMissingOutboxEvents } from "./modules/outbox/outboxReconciliation.service.js";
import createAdmin from "./seeders/createAdmin.js";
import seedCategories from "./seeders/seedCategories.js";
import seedProductCategories from "./seeders/seedProductCategories.js";
import logger from "./utils/logger.js";

const startServer = async () => {
  try {
    await connectDB();

    await connectCloudinary();

    startMediaCleanupJob();
    startPaymentReconciliationJob();
    startOutboxWorker();
    // Run a non-blocking startup reconciliation sweep for non-transactional operations
    reconcileMissingOutboxEvents().catch(() => {});

    // create admin automatically

    if (process.env.SEED_ADMIN === "true") {
      await createAdmin();
    }

    // Seed initial categories

    if (process.env.SEED_CATEGORIES === "true") {
      await seedCategories();
      await seedProductCategories();
    }

    const httpServer = http.createServer(app);
    initSocketServer(httpServer);

    httpServer.listen(env.port, () => {
      logger.info(`Server is running on port ${env.port}`);
    });

    // Graceful PM2 shutdown handling (SIGTERM / SIGINT)
    const gracefulShutdown = async (signal) => {
      logger.info(`Received ${signal}; shutting down gracefully...`);
      try {
        await stopOutboxWorkerGracefully(3500);
        await closeSocketServer();
        await new Promise((resolve) => httpServer.close(resolve));
      } catch (shutdownErr) {
        logger.warn(`Graceful shutdown warning: ${shutdownErr.message}`);
      } finally {
        process.exit(0);
      }
    };

    process.once("SIGTERM", () => gracefulShutdown("SIGTERM"));
    process.once("SIGINT", () => gracefulShutdown("SIGINT"));
  } catch (error) {
    logger.error(`Server failed to start: ${error.message}`);
    process.exit(1);
  }
};

startServer();