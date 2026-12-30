import jwt from 'jsonwebtoken';
import { User, IUserDocument } from './user.model';
import { config } from '../../config/env';
import { AppError } from '../../utils/apiError';
import { sendOtpEmail } from '../../config/mailer';
import { extractImageFields, cleanupReplacedAsset } from '../../utils/imageGuard';
import { createHash, randomInt, timingSafeEqual } from 'crypto';
import { signInState, SIGN_IN_REFUSED, issuedBeforePasswordChange } from './account.status';
import { accountToSignIn, primaryAccount, startSession } from './auth.accounts';
import { DEFAULT_COMPANY, runAsPlatform, runForCompany } from '../tenant/context';
import { assertEmailFree, syncPassword } from '../tenant/membership';
import { companyOfRequest } from '../tenant/companies';

const hashOtp = (code: string) => createHash('sha256').update(code).digest('hex');
const safeEqual = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

export class AuthService {
  static async login(email: string, candidatePass: string, portal?: string) {
    if (!email || !candidatePass) {
      throw new AppError('Email and password are required.', 400);
    }
    return startSession(await accountToSignIn(email, candidatePass, portal));
  }

  static async refreshToken(incomingToken: string) {
    if (!incomingToken) throw new AppError('Refresh token required.', 401);
    try {
      const decoded = jwt.verify(incomingToken, config.jwt.refreshSecret) as { id: string; iat?: number };
      const user = await runAsPlatform(() => User.findById(decoded.id));
      if (!user) throw new AppError('User not found.', 401);
      if (issuedBeforePasswordChange(user, decoded.iat)) throw new AppError('Your password changed. Please sign in again.', 401);
      const state = signInState(user.status);
      if (state !== 'active') throw new AppError(SIGN_IN_REFUSED[state], 403);
      await companyOfRequest(user); // refuses a company that has been switched off
      const accessToken = user.generateAccessToken();
      return { accessToken };
    } catch (err) {
      if (err instanceof AppError) throw err;
      throw new AppError('Invalid or expired refresh token.', 401);
    }
  }

  static async forgotPassword(email: string) {
    if (!email || !email.trim()) {
      throw new AppError('Email is required.', 400);
    }
    const user = await primaryAccount(email);
    if (!user) {
      return { message: 'If that email exists, an OTP code has been sent.' };
    }
    const otpCode = randomInt(100000, 1000000).toString();
    user.otp = hashOtp(otpCode); // only the hash is stored
    user.otpExpiry = new Date(Date.now() + 30 * 60 * 1000); // 30 mins
    user.otpAttempts = 0;
    await runAsPlatform(() => user.save());

    const sent = await sendOtpEmail(user.email, otpCode);
    if (!sent && config.env !== 'production') {
      console.warn(`[Auth] Dev OTP fallback for ${user.email}: ${otpCode}`);
    }
    return { message: 'Verification code sent to your email.' };
  }

  static async verifyOtp(email: string, otpCode: string) {
    const user = await primaryAccount(String(email || ''), '+otp +otpExpiry +otpAttempts');
    if (!user || !user.otp || !user.otpExpiry) {
      throw new AppError('Invalid or expired OTP request.', 400);
    }

    if (Date.now() > user.otpExpiry.getTime()) {
      throw new AppError('OTP has expired. Please request a new one.', 400);
    }

    if (user.lockUntil && user.lockUntil.getTime() > Date.now()) {
      throw new AppError('Too many incorrect codes. Please try again later.', 429);
    }

    if (!safeEqual(user.otp, hashOtp(String(otpCode || '').trim()))) {
      user.otpAttempts += 1;
      if (user.otpAttempts >= 3) {
        user.lockUntil = new Date(Date.now() + 30 * 60 * 1000); // 30 min lock
        user.otp = undefined;
      }
      await runAsPlatform(() => user.save());
      throw new AppError('Incorrect OTP code.', 400);
    }

    const resetToken = jwt.sign({ id: user._id, email: user.email, purpose: 'reset' }, config.jwt.secret, { expiresIn: '15m' });
    return { resetToken, message: 'OTP verified successfully.' };
  }

  static async resetPassword(resetToken: string, newPass: string) {
    if (!newPass || newPass.length < 8) {
      throw new AppError('Password must be at least 8 characters long.', 400);
    }

    let decoded: any;
    try {
      decoded = jwt.verify(resetToken, config.jwt.secret);
      // Session tokens are signed with the same secret: only the one from the email code may set a password.
      if (decoded.purpose !== 'reset') throw new Error('not a reset token');
    } catch {
      throw new AppError('Invalid or expired password reset session.', 401);
    }

    const user = await runAsPlatform(() => User.findById(decoded.id));
    if (!user) throw new AppError('User not found.', 404);

    user.password = newPass;
    user.mustChangePassword = false;
    user.otp = undefined;
    user.otpExpiry = undefined;
    user.otpAttempts = 0;
    await runAsPlatform(() => user.save());
    await syncPassword(user); // the email code proves who owns the login: every company's account gets it

    return { message: 'Password has been reset successfully. You can now sign in.' };
  }

  static async signUp(payload: { name: string; email: string; password: string; role?: any; company?: string; phone?: string; howDidYouHear?: string }) {
    if (!payload.name?.trim() || !payload.email?.trim() || !payload.password || payload.password.length < 8) {
      throw new AppError('Name, valid email, and password (at least 8 characters) are required.', 400);
    }
    await assertEmailFree(payload.email);

    // The public form is the first company's, whatever session the browser may still hold.
    const user = await runForCompany(DEFAULT_COMPANY, async () => {
      const created = await User.create({
        name: payload.name.trim(),
        email: payload.email.toLowerCase().trim(),
        password: payload.password,
        // Never taken from the request: staff accounts are only created by staff.
        role: 'Agent',
        status: 'pending_approval',
        company: payload.company || 'Instapost',
        phone: payload.phone || '',
        howDidYouHear: String(payload.howDidYouHear || '').trim().slice(0, 200),
      });

      const { NotificationService } = await import('../notification/notification.service');
      await NotificationService.safeNotify({
        recipientRole: 'Sign company', // Admin also reads Sign company notifications; both can approve sign-ups
        title: `New User Registered: ${created.name}`,
        message: `${created.email} (${created.role}) created an account.`,
        type: 'approval',
        referenceId: created._id.toString(),
        createdBy: created.name,
      });
      return created;
    });

    const sanitized = user.toObject();
    delete sanitized.password;
    delete sanitized.refreshToken;

    return { user: sanitized };
  }

  static async changePassword(userId: string, currentPassword: string, newPassword: string) {
    if (!currentPassword || !newPassword || newPassword.length < 8) {
      throw new AppError('Current password and a new password of at least 8 characters are required.', 400);
    }
    const user = await runAsPlatform(() => User.findById(userId).select('+password'));
    if (!user) throw new AppError('User not found.', 404);

    const isMatch = await user.comparePassword(currentPassword);
    if (!isMatch) {
      throw new AppError('Current password is incorrect.', 401);
    }

    if (user.mustChangePassword && currentPassword === newPassword) throw new AppError('Choose a password different from the temporary one.', 400);
    const previousHash = user.password;
    user.password = newPassword;
    user.mustChangePassword = false;
    await runAsPlatform(() => user.save());
    await syncPassword(user, previousHash);
    return { message: 'Password updated successfully.' };
  }

  static async updateProfile(userId: string, payload: any) {
    const user = await User.findById(userId);
    if (!user) throw new AppError('User not found.', 404);

    if (payload.name) user.name = payload.name;
    if (payload.phone !== undefined) user.phone = payload.phone;
    if (payload.company !== undefined) user.company = payload.company;
    if (payload.office !== undefined) user.office = payload.office;
    if (payload.brokerage !== undefined) user.brokerage = payload.brokerage;

    const { hasImageUpdate, imageUrl, publicId } = extractImageFields(payload);
    if (hasImageUpdate) {
      const oldPublicId = user.publicId;
      user.imageUrl = imageUrl;
      user.publicId = publicId;
      await cleanupReplacedAsset(oldPublicId, publicId);
    }

    await user.save();
    const sanitized = user.toObject();
    delete sanitized.password;
    delete sanitized.refreshToken;
    return sanitized;
  }
}

