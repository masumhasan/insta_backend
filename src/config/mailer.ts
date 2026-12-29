import nodemailer from 'nodemailer';
import { config } from './env';

const transporter = nodemailer.createTransport({
  service: 'gmail',
  auth: {
    user: config.smtp.email,
    pass: config.smtp.password,
  },
});

export const sendOtpEmail = async (toEmail: string, otpCode: string): Promise<boolean> => {
  try {
    const mailOptions = {
      from: `"Instapost Sign Tracker" <${config.smtp.email}>`,
      to: toEmail,
      subject: 'Instapost Verification Code',
      html: `
        <div style="font-family: Arial, sans-serif; padding: 20px; color: #333;">
          <h2 style="color: #0988dd;">Instapost Verification Code</h2>
          <p>You requested a verification code for your account.</p>
          <div style="margin: 20px 0; padding: 15px; background: #f0f7ff; border-left: 4px solid #0988dd; font-size: 24px; font-weight: bold; letter-spacing: 4px; color: #0988dd;">
            ${otpCode}
          </div>
          <p>This code will expire in 30 minutes. If you did not make this request, please ignore this email.</p>
        </div>
      `,
    };

    await transporter.sendMail(mailOptions);
    return true;
  } catch (error) {
    console.error('[Mailer] Failed to send email:', error);
    return false;
  }
};


/** An administrator started a password reset: the person gets a new temporary password to sign in with, then changes it in Settings. */
export const sendTempPasswordEmail = async (toEmail: string, name: string, tempPassword: string): Promise<boolean> => {
  try {
    await transporter.sendMail({
      from: `"Instapost Sign Tracker" <${config.smtp.email}>`,
      to: toEmail,
      subject: 'Your Instapost password was reset',
      html: `
        <div style="font-family: Arial, sans-serif; padding: 20px; color: #333;">
          <h2 style="color: #0988dd;">Your password was reset</h2>
          <p>Hi ${String(name || '').replace(/[<>&]/g, '')}, an Instapost administrator reset your password. Sign in with this temporary password, then change it under Settings &gt; Password.</p>
          <div style="margin: 20px 0; padding: 15px; background: #f0f7ff; border-left: 4px solid #0988dd; font-size: 20px; font-weight: bold; font-family: monospace; color: #0988dd;">${tempPassword}</div>
          <p>If you did not expect this, contact your administrator.</p>
        </div>
      `,
    });
    return true;
  } catch (error) {
    console.error('[Mailer] Failed to send email:', (error as Error)?.message);
    return false;
  }
};

const invoiceTransporter = config.invoiceMail.email && config.invoiceMail.password
  ? nodemailer.createTransport({ service: 'gmail', auth: { user: config.invoiceMail.email, pass: config.invoiceMail.password } })
  : null;
export const invoiceMailConfigured = () => !!invoiceTransporter;

/** Sends from the invoice mailbox. Returns false (never throws) so one bad address cannot stop a batch; the caller retries next run. */
export const sendInvoiceMail = async (m: { to: string; subject: string; html: string; attachments?: { filename: string; content: Buffer }[] }): Promise<boolean> => {
  if (!invoiceTransporter) return false;
  try {
    await invoiceTransporter.sendMail({ from: `"Instapost Sign Tracker" <${config.invoiceMail.email}>`, ...m });
    return true;
  } catch (error) {
    console.error('[Mailer] Invoice email failed:', (error as Error)?.message);
    return false;
  }
};
