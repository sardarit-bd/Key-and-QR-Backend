import mediaCleanupService from "../modules/media-cleanup/mediaCleanup.service.js";
import logger from "../utils/logger.js";

let isRunning = false;

export const startMediaCleanupJob = () => {
  const timer = setInterval(async () => {
    if (isRunning) {
      logger.warn("Media cleanup job skipped: previous run still in progress");
      return;
    }

    isRunning = true;
    try {
      await mediaCleanupService.processMediaCleanupQueue();
    } catch (error) {
      logger.error(`Media cleanup job failed: ${error.message}`);
    } finally {
      isRunning = false;
    }
  }, 60 * 1000);

  if (typeof timer.unref === "function") {
    timer.unref();
  }

  return timer;
};