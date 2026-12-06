import nodemailer from "nodemailer";
import env from "../config/env.js";
import logger from "./logger.js";
import AppError from "./AppError.js";
import httpStatus from "../constants/httpStatus.js";

const sendEmail = async ({ to, subject, html, suppressLogBody = false }) => {
  // Check if SMTP credentials are configured (supports EMAIL_* or SMTP_*)
  if (!env.emailHost || !env.emailUser || !env.emailPass) {
    if (env.nodeEnv !== "production") {
      logger.warn(`[sendEmail] SMTP credentials (EMAIL_HOST/SMTP_HOST, EMAIL_USER/SMTP_USER, EMAIL_PASS/SMTP_PASS) not configured in development environment.`);
      console.log(`\n================== [DEV EMAIL SIMULATION] ==================`);
      console.log(`To: ${to}`);
      console.log(`Subject: ${subject}`);
      console.log(`Timestamp: ${new Date().toISOString()}`);
      console.log(`------------------------------------------------------------`);
      console.log(suppressLogBody ? "[Redacted sensitive email body]" : html);
      console.log(`============================================================\n`);
      return { messageId: "dev-simulated-" + Date.now(), simulated: true };
    }

    throw new AppError(
      httpStatus.SERVICE_UNAVAILABLE,
      "Email service is currently unavailable. Please contact support."
    );
  }

  try {
    const transporter = nodemailer.createTransport({
      host: env.emailHost,
      port: env.emailPort,
      secure: env.emailSecure,
      auth: {
        user: env.emailUser,
        pass: env.emailPass,
      },
    });

    const fromAddress = env.emailFrom
      ? env.emailFrom.includes("<")
        ? env.emailFrom
        : `MyInspireTag <${env.emailFrom}>`
      : `MyInspireTag <${env.emailUser}>`;

    const result = await transporter.sendMail({
      from: fromAddress,
      to,
      subject,
      html,
    });

    const acceptedCount = Array.isArray(result?.accepted) ? result.accepted.length : 0;
    const rejectedCount = Array.isArray(result?.rejected) ? result.rejected.length : 0;

    if (acceptedCount === 0 || rejectedCount > 0) {
      logger.error(`[sendEmail] SMTP server rejected delivery`, {
        messageId: result?.messageId || null,
        acceptedCount,
        rejectedCount,
        response: result?.response || null,
      });
      throw new AppError(
        httpStatus.BAD_GATEWAY,
        "SMTP server did not accept the email for delivery."
      );
    }

    logger.info(`[sendEmail] Email accepted by SMTP server`, {
      messageId: result?.messageId || null,
      acceptedCount,
      rejectedCount,
    });

    return { ...result, simulated: false };
  } catch (error) {
    if (error instanceof AppError) {
      throw error;
    }

    logger.error(`[sendEmail] Failed to send email:`, {
      code: error.code || null,
      responseCode: error.responseCode || null,
      message: error.message,
    });

    if (env.nodeEnv !== "production") {
      throw new AppError(
        httpStatus.BAD_GATEWAY,
        `Failed to send email (${error.message}). Check SMTP configuration in backend .env.`
      );
    }

    throw new AppError(
      httpStatus.BAD_GATEWAY,
      "Unable to send email at this time. Please try again later."
    );
  }
};

export default sendEmail;