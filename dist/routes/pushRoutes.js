"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = __importDefault(require("express"));
const mongoose_1 = __importDefault(require("mongoose"));
const auth_1 = require("../middleware/auth");
const chatRoomQueries_1 = require("../utils/chatRoomQueries");
const pushService_1 = require("../utils/pushService");
const router = express_1.default.Router();
// Public VAPID key required by browser PushManager.subscribe()
router.get('/vapid-public-key', async (_req, res) => {
    try {
        const config = await (0, pushService_1.getPublicVapidKey)();
        res.json(config);
    }
    catch (error) {
        console.error('Failed to get VAPID public key:', error);
        res.status(500).json({ message: error?.message || 'Failed to get push configuration' });
    }
});
// Authenticated push status & real-time unread count for current user
router.get('/status', auth_1.authenticate, async (req, res) => {
    try {
        const userId = String(req.user?.id || '');
        const userRole = String(req.user?.role || 'employee');
        const db = mongoose_1.default.connection?.db;
        const [subscribedCount, unreadMap] = await Promise.all([
            (0, pushService_1.getSubscriptionCountForUser)(userId),
            (0, chatRoomQueries_1.getUnreadCountsForUsers)(db, userId ? [{ userId, userRole }] : [])
        ]);
        res.json({
            configured: true,
            subscribedCount,
            totalUnread: unreadMap.get(userId) ?? 0
        });
    }
    catch (error) {
        console.error('Failed to fetch push status:', error);
        res.status(500).json({ message: error?.message || 'Failed to fetch push status' });
    }
});
// Save or update a browser/PWA PushSubscription for current authenticated user
router.post('/subscribe', auth_1.authenticate, async (req, res) => {
    try {
        const userId = String(req.user?.id || '');
        const userRole = String(req.user?.role || 'employee');
        const { subscription } = req.body || {};
        await (0, pushService_1.saveUserPushSubscription)({
            userId,
            userRole,
            subscription,
            userAgent: req.headers['user-agent']
        });
        const db = mongoose_1.default.connection?.db;
        const unreadMap = await (0, chatRoomQueries_1.getUnreadCountsForUsers)(db, userId ? [{ userId, userRole }] : []);
        res.json({
            success: true,
            totalUnread: unreadMap.get(userId) ?? 0
        });
    }
    catch (error) {
        console.error('Failed to save push subscription:', error);
        res.status(400).json({ message: error?.message || 'Failed to save push subscription' });
    }
});
// Unregister device push subscription (called on logout or opt-out)
router.post('/unsubscribe', auth_1.authenticate, async (req, res) => {
    try {
        const userId = String(req.user?.id || '');
        const { endpoint } = req.body || {};
        await (0, pushService_1.removeUserPushSubscription)({ userId, endpoint });
        res.json({ success: true });
    }
    catch (error) {
        console.error('Failed to unsubscribe push notifications:', error);
        res.status(500).json({ message: error?.message || 'Failed to remove push subscription' });
    }
});
// Send an immediate test push notification to all registered devices of current user
router.post('/test', auth_1.authenticate, async (req, res) => {
    try {
        const userId = String(req.user?.id || '');
        const userRole = String(req.user?.role || 'employee');
        const result = await (0, pushService_1.sendTestPushToUser)(userId, userRole);
        res.json({
            success: result.sent > 0,
            ...result
        });
    }
    catch (error) {
        console.error('Failed to send test push notification:', error);
        res.status(500).json({ message: error?.message || 'Failed to send test push notification' });
    }
});
exports.default = router;
//# sourceMappingURL=pushRoutes.js.map