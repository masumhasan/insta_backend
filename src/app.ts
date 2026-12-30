import express, { Application, Request, Response } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import morgan from 'morgan';
import cookieParser from 'cookie-parser';
import { notFoundHandler } from './middlewares/notFoundHandler';
import { errorHandler } from './middlewares/errorHandler';
import { optionalAuthenticate, enforcePasswordChange } from './middlewares/auth.middleware';
import { connectDatabase } from './config/database';
import { tenantContext } from './modules/tenant/context';
import mongoose from 'mongoose';
import { authRoutes } from './modules/auth/auth.routes';
import { adminRoutes } from './modules/admin/admin.routes';
import { userRoutes } from './modules/user/user.routes';
import { catalogRoutes } from './modules/catalog/catalog.routes';
import { orderRoutes } from './modules/order/order.routes';
import { inventoryRoutes } from './modules/inventory/inventory.routes';
import { uploadRoutes } from './modules/upload/upload.routes';
import { notificationRoutes } from './modules/notification/notification.routes';
import { opsRoutes } from './modules/ops/ops.routes';
import { invoiceRoutes } from './modules/invoice/invoice.routes';
import { favoriteRoutes } from './modules/favorite/favorite.routes';
import { geoRoutes } from './modules/geo/geo.routes';
import { leadRoutes } from './modules/lead/lead.routes';
import { paymentRoutes } from './modules/payment/payment.routes';
import { auditImpersonatedActions } from './modules/admin/impersonation.controller';

const app: Application = express();

// Security and utility middlewares - CORS must run before helmet to handle preflights properly
app.use(
  cors({
    origin: (origin, callback) => {
      // Allow requests with no origin (e.g. mobile apps/curl) or any origin in dev/production
      callback(null, true);
    },
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'X-Requested-With', 'x-reset-token', 'X-Sign-Company'],
  })
);
app.use(
  helmet({
    crossOriginResourcePolicy: { policy: 'cross-origin' },
    crossOriginOpenerPolicy: false,
  })
);

app.use(express.json({ limit: '20mb' }));
app.use(express.urlencoded({ extended: true, limit: '20mb' }));
app.use(cookieParser());
app.use(morgan('dev'));
// After the body parsers (their stream callbacks would lose it), before anything that reads the database.
app.use(tenantContext);
app.use(optionalAuthenticate);
app.use(enforcePasswordChange);

// Health check endpoints
app.get('/health', (_req: Request, res: Response) => {
  res.status(200).json({
    status: 'OK',
    uptime: process.uptime(),
    timestamp: new Date().toISOString(),
    database: mongoose.connection.readyState === 1 ? 'connected' : 'connecting/disconnected',
  });
});

app.get('/api/health', (_req: Request, res: Response) => {
  res.status(200).json({
    status: 'OK',
    uptime: process.uptime(),
    timestamp: new Date().toISOString(),
    database: mongoose.connection.readyState === 1 ? 'connected' : 'connecting/disconnected',
  });
});

// Serverless / Lambda database connection middleware
// Ensures MongoDB connection is established and reused for all incoming API routes
app.use(async (_req: Request, _res: Response, next) => {
  try {
    await connectDatabase();
    next();
  } catch (error) {
    next(error);
  }
});

// Audit trail for an Admin acting as a Sign Company (no-op for normal sessions).
app.use(auditImpersonatedActions);

// Auth Routes (mounted on both /auth and /api/v1/auth for portal compatibility)
app.use('/auth', authRoutes);
app.use('/api/v1/auth', authRoutes);

// Admin Routes (mounted on both /admin and /api/v1/admin for portal compatibility)
app.use('/admin', adminRoutes);
app.use('/api/v1/admin', adminRoutes);

// Users Management Routes
app.use('/admin/users', userRoutes);
app.use('/api/v1/users', userRoutes);
app.use('/users', userRoutes);

// Catalog Routes
app.use('/catalog', catalogRoutes);
app.use('/api/v1/catalog', catalogRoutes);

// Orders Routes (used by Admin, Sign Company, Installer)
app.use('/orders', orderRoutes);
app.use('/api/v1/orders', orderRoutes);

// Inventory Routes (used by Warehouse, Sign Company)
app.use('/inventory', inventoryRoutes);
app.use('/api/v1/inventory', inventoryRoutes);

// Centralized Cloudinary Upload Routes
app.use('/upload', uploadRoutes);
app.use('/api/v1/upload', uploadRoutes);

// Notifications & Operations (Media Tasks, Calendars, Settings, Deliveries)
app.use('/notifications', notificationRoutes);
app.use('/api/v1/notifications', notificationRoutes);
app.use('/ops', opsRoutes);
app.use('/api/v1/ops', opsRoutes);

// Invoices Routes (Client & Technician Invoices)
app.use('/invoices', invoiceRoutes);
app.use('/api/v1/invoices', invoiceRoutes);

// Favorite sign layouts // Centralized error and 404 handlers address lookup
app.use('/favorites', favoriteRoutes);
app.use('/api/v1/favorites', favoriteRoutes);
// CRM leads: potential clients added by hand, converted into Agents / Offices (staff only).
app.use('/leads', leadRoutes);
app.use('/api/v1/leads', leadRoutes);
app.use('/geo', geoRoutes);
app.use('/api/v1/geo', geoRoutes);
// Stripe card payments (saved cards, charging orders). Answers 503 when STRIPE_SECRET_KEY is not set.
app.use('/payments', paymentRoutes);
app.use('/api/v1/payments', paymentRoutes);

// Centralized error and 404 handlers
app.use(notFoundHandler);
app.use(errorHandler);

export default app;
