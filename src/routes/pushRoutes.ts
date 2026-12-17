import express from 'express';
import mongoose from 'mongoose';
import { authenticate } from '../middleware/auth';
import { getUnreadCountsForUsers } from '../utils/chatRoomQueries';
import {
  getPublicVapidKey,
  getSubscriptionCountForUser,
  removeUserPushSubscription,
  saveUserPushSubscription,
  sendTestPushToUser
} from '../utils/pushService';

const router = express.Router();

// Public VAPID key required by browser PushManager.subscribe()
router.get('/vapid-public-key', async (_req, res) => {
  try {
    const config = await getPublicVapidKey();
    res.json(config);
  } catch (error: any) {
    console.error('Failed to get VAPID public key:', error);
    res.status(500).json({ message: error?.message || 'Failed to get push configuration' });
  }
});

// Authenticated push status & real-time unread count for current user
router.get('/status', authenticate, async (req: any, res: any) => {
  try {
    const userId = String(req.user?.id || '');
    const userRole = String(req.user?.role || 'employee');
    const db = mongoose.connection?.db;
    const [subscribedCount, unreadMap] = await Promise.all([
      getSubscriptionCountForUser(userId),
      getUnreadCountsForUsers(db, userId ? [{ userId, userRole }] : [])
    ]);
    res.json({
      configured: true,
      subscribedCount,
      totalUnread: unreadMap.get(userId) ?? 0
    });
  } catch (error: any) {
    console.error('Failed to fetch push status:', error);
    res.status(500).json({ message: error?.message || 'Failed to fetch push status' });
  }
});

// Save or update a browser/PWA PushSubscription for current authenticated user
router.post('/subscribe', authenticate, async (req: any, res: any) => {
  try {
    const userId = String(req.user?.id || '');
    const userRole = String(req.user?.role || 'employee');
    const { subscription } = req.body || {};

    await saveUserPushSubscription({
      userId,
      userRole,
      subscription,
      userAgent: req.headers['user-agent']
    });

    const db = mongoose.connection?.db;
    const unreadMap = await getUnreadCountsForUsers(db, userId ? [{ userId, userRole }] : []);

    res.json({
      success: true,
      totalUnread: unreadMap.get(userId) ?? 0
    });
  } catch (error: any) {
    console.error('Failed to save push subscription:', error);
    res.status(400).json({ message: error?.message || 'Failed to save push subscription' });
  }
});

// Unregister device push subscription (called on logout or opt-out)
router.post('/unsubscribe', authenticate, async (req: any, res: any) => {
  try {
    const userId = String(req.user?.id || '');
    const { endpoint } = req.body || {};
    await removeUserPushSubscription({ userId, endpoint });
    res.json({ success: true });
  } catch (error: any) {
    console.error('Failed to unsubscribe push notifications:', error);
    res.status(500).json({ message: error?.message || 'Failed to remove push subscription' });
  }
});

// Send an immediate test push notification to all registered devices of current user
router.post('/test', authenticate, async (req: any, res: any) => {
  try {
    const userId = String(req.user?.id || '');
    const userRole = String(req.user?.role || 'employee');
    const result = await sendTestPushToUser(userId, userRole);
    res.json({
      success: result.sent > 0,
      ...result
    });
  } catch (error: any) {
    console.error('Failed to send test push notification:', error);
    res.status(500).json({ message: error?.message || 'Failed to send test push notification' });
  }
});

export default router;
