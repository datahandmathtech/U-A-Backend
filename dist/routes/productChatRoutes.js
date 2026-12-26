"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = __importDefault(require("express"));
const mongoose_1 = __importDefault(require("mongoose"));
const index_1 = require("../index");
const auth_1 = require("../middleware/auth");
const fastCache_1 = require("../utils/fastCache");
const dashboardChatHelpers_1 = require("../utils/dashboardChatHelpers");
const chatRoomQueries_1 = require("../utils/chatRoomQueries");
const pushService_1 = require("../utils/pushService");
const router = express_1.default.Router();
const resolveViewer = async (req, db) => {
    const userId = String(req.user?.id || req.user?.userId || '');
    const fallbackRole = String(req.user?.role || 'employee');
    const cached = userId ? fastCache_1.fastCache.get(`chat_user_${userId}`) : null;
    if (cached)
        return cached;
    let userName = req.user?.name || '';
    let userRole = fallbackRole;
    if (userId) {
        try {
            if (db && mongoose_1.default.Types.ObjectId.isValid(userId)) {
                const u = await db.collection('User').findOne({ _id: new mongoose_1.default.Types.ObjectId(userId) }, { projection: { name: 1, role: 1 } });
                if (u?.name)
                    userName = u.name;
                if (u?.role)
                    userRole = u.role;
            }
            else {
                const u = await index_1.prisma.user.findUnique({
                    where: { id: userId },
                    select: { name: true, role: true }
                });
                if (u?.name)
                    userName = u.name;
                if (u?.role)
                    userRole = u.role;
            }
        }
        catch {
            // Fall back to JWT payload / body hints if DB lookup fails
        }
    }
    const resolved = {
        userId,
        userName: userName || req.body?.senderName || (userRole === 'admin' ? 'Admin User' : 'Staff User'),
        userRole
    };
    if (userId) {
        fastCache_1.fastCache.set(`chat_user_${userId}`, resolved, 300);
    }
    return resolved;
};
const resolveProjectContext = async (slabOrProjectId, providedProjectId, db) => {
    let targetProjectId = providedProjectId ? String(providedProjectId) : '';
    let targetSlabId = String(slabOrProjectId);
    if (db && mongoose_1.default.Types.ObjectId.isValid(slabOrProjectId)) {
        const slab = await db.collection('Slab').findOne({ _id: new mongoose_1.default.Types.ObjectId(slabOrProjectId) }, { projection: { projectId: 1 } });
        if (slab?.projectId) {
            targetProjectId = slab.projectId.toString();
        }
        else if (!targetProjectId) {
            targetProjectId = slabOrProjectId;
            const firstSlab = await db.collection('Slab').findOne({ projectId: { $in: (0, chatRoomQueries_1.toIdCandidates)(targetProjectId) } }, { projection: { _id: 1 } });
            if (firstSlab?._id)
                targetSlabId = firstSlab._id.toString();
        }
    }
    else {
        const existingSlab = await index_1.prisma.slab.findUnique({
            where: { id: String(slabOrProjectId) },
            select: { id: true, projectId: true }
        }).catch(() => null);
        if (existingSlab) {
            targetSlabId = existingSlab.id;
            if (!targetProjectId)
                targetProjectId = existingSlab.projectId;
        }
        else {
            if (!targetProjectId)
                targetProjectId = String(slabOrProjectId);
            const firstSlab = await index_1.prisma.slab.findFirst({
                where: { projectId: targetProjectId },
                select: { id: true }
            }).catch(() => null);
            targetSlabId = firstSlab?.id || targetProjectId;
        }
    }
    return { targetProjectId, targetSlabId };
};
// GET active Work Order chat rooms AND permanently saved Completed Work Order chat rooms
router.get('/rooms/summary', auth_1.authenticate, async (req, res) => {
    try {
        const db = mongoose_1.default.connection?.db;
        const viewer = await resolveViewer(req, db);
        const cacheKey = `chat_rooms_${viewer.userId}_${viewer.userRole}`;
        const cached = fastCache_1.fastCache.get(cacheKey);
        if (cached)
            return res.json(cached);
        const { activeMap, completedMap } = await (0, chatRoomQueries_1.getWorkOrderChatMaps)(db);
        const activeProjectIds = Array.from(activeMap.keys());
        const completedProjectIds = Array.from(completedMap.keys());
        const allProjectIds = [...activeProjectIds, ...completedProjectIds];
        if (allProjectIds.length === 0) {
            return res.json({ totalUnread: 0, roomsCount: 0, completedCount: 0, rooms: [], completedRooms: [] });
        }
        let messages = [];
        if (db) {
            const candidateIds = allProjectIds.flatMap((id) => (0, chatRoomQueries_1.toIdCandidates)(id));
            const rawMsgs = await db.collection('ProductMessage')
                .find({ projectId: { $in: candidateIds } })
                .sort({ createdAt: 1 })
                .toArray();
            messages = rawMsgs.map(chatRoomQueries_1.normalizeMessage);
        }
        else {
            const rawMsgs = await index_1.prisma.productMessage.findMany({
                where: { projectId: { in: allProjectIds } },
                orderBy: { createdAt: 'asc' }
            });
            messages = rawMsgs.map(chatRoomQueries_1.normalizeMessage);
        }
        const statsMap = new Map();
        let totalUnread = 0;
        for (const msg of messages) {
            const pId = msg.projectId;
            const isActive = activeMap.has(pId);
            const isCompleted = completedMap.has(pId);
            if (!isActive && !isCompleted)
                continue;
            let entry = statsMap.get(pId);
            if (!entry) {
                entry = { unreadCount: 0, totalMessages: 0, lastMsg: null };
                statsMap.set(pId, entry);
            }
            entry.totalMessages += 1;
            entry.lastMsg = msg;
            // Only active Work Orders contribute to live unread notifications; completed orders keep saved history with 0 unread badge
            if (isActive && (0, dashboardChatHelpers_1.isMessageUnreadForViewer)(msg, viewer.userId, viewer.userRole)) {
                entry.unreadCount += 1;
                totalUnread += 1;
            }
        }
        const buildRoomDto = (pId, proj, isCompleted) => {
            const stats = statsMap.get(pId);
            const lastMsg = stats?.lastMsg || null;
            const previewText = lastMsg
                ? (lastMsg.message || (lastMsg.attachments?.length ? '📷 Photo attachment' : ''))
                : '';
            return {
                projectId: pId,
                slabId: proj.firstSlabId || pId,
                workOrderId: proj.projectId,
                projectName: proj.name,
                clientName: proj.clientName,
                status: proj.status,
                isCompleted,
                customerPhoto: proj.customerPhoto,
                lastMessage: previewText,
                lastMessageTime: lastMsg?.createdAt || null,
                lastMessageSortTime: new Date(lastMsg?.createdAt || proj.updatedAt || proj.createdAt || 0).getTime(),
                lastSenderId: lastMsg?.senderId || null,
                lastSenderName: lastMsg?.senderName || null,
                lastSenderRole: lastMsg?.senderRole || null,
                lastMessageReadBy: lastMsg?.readBy || [],
                lastMessageIsReadByAdmin: lastMsg?.isReadByAdmin || false,
                hasAttachments: Boolean(lastMsg?.attachments?.length),
                totalMessages: stats?.totalMessages || 0,
                unreadCount: isCompleted ? 0 : (stats?.unreadCount || 0)
            };
        };
        const sortRooms = (list) => list.sort((a, b) => {
            if ((b.unreadCount > 0 ? 1 : 0) !== (a.unreadCount > 0 ? 1 : 0)) {
                return (b.unreadCount > 0 ? 1 : 0) - (a.unreadCount > 0 ? 1 : 0);
            }
            if (Boolean(b.lastMessageTime) !== Boolean(a.lastMessageTime)) {
                return b.lastMessageTime ? 1 : -1;
            }
            return b.lastMessageSortTime - a.lastMessageSortTime;
        });
        const rooms = sortRooms(activeProjectIds.map((pId) => buildRoomDto(pId, activeMap.get(pId), false)));
        const completedRooms = sortRooms(completedProjectIds.map((pId) => buildRoomDto(pId, completedMap.get(pId), true)));
        const payload = {
            totalUnread,
            roomsCount: rooms.length,
            completedCount: completedRooms.length,
            rooms,
            completedRooms
        };
        fastCache_1.fastCache.set(cacheKey, payload, 30);
        res.json(payload);
    }
    catch (error) {
        console.error('Error fetching chat rooms summary:', error);
        res.status(500).json({ message: error.message || 'Failed to fetch chat rooms summary' });
    }
});
// GET unread alerts for the currently authenticated user across active (non-completed) rooms
router.get('/unread/admin-alerts', auth_1.authenticate, async (req, res) => {
    try {
        const db = mongoose_1.default.connection?.db;
        const viewer = await resolveViewer(req, db);
        const cacheKey = `chat_alerts_${viewer.userId}_${viewer.userRole}`;
        const cached = fastCache_1.fastCache.get(cacheKey);
        if (cached)
            return res.json(cached);
        const activeProjectMap = await (0, chatRoomQueries_1.getActiveProjectMap)(db);
        const activeProjectIds = Array.from(activeProjectMap.keys());
        if (activeProjectIds.length === 0) {
            return res.json({ totalUnread: 0, alertsCount: 0, alerts: [] });
        }
        let messages = [];
        if (db) {
            const candidateIds = activeProjectIds.flatMap((id) => (0, chatRoomQueries_1.toIdCandidates)(id));
            const rawMsgs = await db.collection('ProductMessage')
                .find({ projectId: { $in: candidateIds } })
                .sort({ createdAt: -1 })
                .toArray();
            messages = rawMsgs.map(chatRoomQueries_1.normalizeMessage);
        }
        else {
            const rawMsgs = await index_1.prisma.productMessage.findMany({
                where: { projectId: { in: activeProjectIds } },
                orderBy: { createdAt: 'desc' }
            });
            messages = rawMsgs.map(chatRoomQueries_1.normalizeMessage);
        }
        const projectAlertMap = new Map();
        let totalUnread = 0;
        for (const msg of messages) {
            const pKey = msg.projectId || msg.slabId;
            const proj = activeProjectMap.get(pKey);
            if (!proj)
                continue;
            if (!(0, dashboardChatHelpers_1.isMessageUnreadForViewer)(msg, viewer.userId, viewer.userRole))
                continue;
            totalUnread += 1;
            if (!projectAlertMap.has(pKey)) {
                projectAlertMap.set(pKey, {
                    slabId: proj.firstSlabId || pKey,
                    slabName: proj.name || 'Work Order Chat',
                    slabSize: '',
                    projectId: pKey,
                    projectName: proj.name || 'Work Order',
                    workOrderId: proj.projectId || '',
                    clientName: proj.clientName || '',
                    customerPhoto: proj.customerPhoto || '',
                    lastMessage: msg.message,
                    lastSenderId: msg.senderId,
                    lastSenderName: msg.senderName,
                    lastSenderRole: msg.senderRole,
                    lastMessageTime: msg.createdAt,
                    hasAttachments: Boolean(msg.attachments && msg.attachments.length > 0),
                    unreadCount: 1
                });
            }
            else {
                projectAlertMap.get(pKey).unreadCount += 1;
            }
        }
        const alerts = Array.from(projectAlertMap.values());
        const payload = {
            totalUnread,
            alertsCount: alerts.length,
            alerts
        };
        fastCache_1.fastCache.set(cacheKey, payload, 30);
        res.json(payload);
    }
    catch (error) {
        console.error('Error fetching user chat alerts:', error);
        res.status(500).json({ message: error.message || 'Failed to fetch alerts' });
    }
});
// GET all messages for a project (or slab) - permanent history remains readable even after completion
router.get('/:slabId', auth_1.authenticate, async (req, res) => {
    try {
        const { slabId } = req.params;
        if (!slabId) {
            return res.status(400).json({ message: 'slabId is required' });
        }
        const db = mongoose_1.default.connection?.db;
        const viewer = await resolveViewer(req, db);
        const { targetProjectId } = await resolveProjectContext(slabId, undefined, db);
        let messages = [];
        if (db) {
            const projectCandidates = (0, chatRoomQueries_1.toIdCandidates)(targetProjectId);
            const slabCandidates = (0, chatRoomQueries_1.toIdCandidates)(slabId);
            const rawMsgs = await db.collection('ProductMessage')
                .find({
                $or: [
                    { projectId: { $in: projectCandidates } },
                    { slabId: { $in: slabCandidates } }
                ]
            })
                .sort({ createdAt: 1 })
                .toArray();
            messages = rawMsgs.map(chatRoomQueries_1.normalizeMessage);
        }
        else {
            const rawMsgs = await index_1.prisma.productMessage.findMany({
                where: {
                    OR: [
                        { projectId: targetProjectId },
                        { slabId }
                    ]
                },
                orderBy: { createdAt: 'asc' }
            });
            messages = rawMsgs.map(chatRoomQueries_1.normalizeMessage);
        }
        const unreadCount = messages.filter((m) => (0, dashboardChatHelpers_1.isMessageUnreadForViewer)(m, viewer.userId, viewer.userRole)).length;
        res.json({
            messages,
            unreadCount
        });
    }
    catch (error) {
        console.error('Error fetching product messages:', error);
        res.status(500).json({ message: error.message || 'Failed to fetch messages' });
    }
});
// POST a new message for a project (or slab)
router.post('/:slabId', auth_1.authenticate, async (req, res) => {
    try {
        const { slabId } = req.params;
        const { projectId, message, attachments = [] } = req.body;
        const cleanAttachments = Array.isArray(attachments) ? attachments.filter(Boolean) : [];
        const cleanMessage = (message || '').trim() || (cleanAttachments.length > 0 ? '📷 Photo attachment' : '');
        if (!slabId || !cleanMessage) {
            return res.status(400).json({ message: 'slabId and message or attachment are required' });
        }
        const db = mongoose_1.default.connection?.db;
        const viewer = await resolveViewer(req, db);
        const { targetProjectId, targetSlabId } = await resolveProjectContext(slabId, projectId, db);
        const isSenderAdmin = viewer.userRole === 'admin' || viewer.userRole === 'manager';
        const now = new Date();
        const initialReadBy = viewer.userId
            ? [{
                    userId: viewer.userId,
                    userName: viewer.userName,
                    userRole: viewer.userRole,
                    seenAt: now
                }]
            : [];
        const newMsg = await index_1.prisma.productMessage.create({
            data: {
                slabId: targetSlabId,
                projectId: targetProjectId,
                senderId: viewer.userId && mongoose_1.default.Types.ObjectId.isValid(viewer.userId) ? viewer.userId : undefined,
                senderName: viewer.userName,
                senderRole: viewer.userRole,
                message: cleanMessage,
                attachments: cleanAttachments,
                isReadByAdmin: isSenderAdmin,
                readAt: isSenderAdmin ? now : null,
                readBy: initialReadBy
            }
        });
        fastCache_1.fastCache.invalidate('chat_rooms_');
        fastCache_1.fastCache.invalidate('chat_alerts_');
        res.json({
            success: true,
            message: (0, chatRoomQueries_1.normalizeMessage)(newMsg)
        });
        void (0, pushService_1.sendChatPushNotifications)({
            projectId: targetProjectId,
            slabId: targetSlabId,
            senderId: viewer.userId,
            senderName: viewer.userName,
            senderRole: viewer.userRole,
            message: cleanMessage,
            attachments: cleanAttachments
        });
    }
    catch (error) {
        console.error('Error posting product message:', error);
        res.status(500).json({ message: error.message || 'Failed to post message' });
    }
});
// PATCH mark all unread messages in a project/slab as read by the current authenticated user
router.patch('/read/:slabId', auth_1.authenticate, async (req, res) => {
    try {
        const { slabId } = req.params;
        if (!slabId) {
            return res.status(400).json({ message: 'slabId is required' });
        }
        const db = mongoose_1.default.connection?.db;
        const viewer = await resolveViewer(req, db);
        const { targetProjectId } = await resolveProjectContext(slabId, undefined, db);
        const isAdminViewer = viewer.userRole === 'admin' || viewer.userRole === 'manager';
        const now = new Date();
        let updatedCount = 0;
        if (db) {
            const projectCandidates = (0, chatRoomQueries_1.toIdCandidates)(targetProjectId);
            const slabCandidates = (0, chatRoomQueries_1.toIdCandidates)(slabId);
            const existingMsgs = await db.collection('ProductMessage')
                .find({
                $or: [
                    { projectId: { $in: projectCandidates } },
                    { slabId: { $in: slabCandidates } }
                ]
            }, { projection: { _id: 1, senderId: 1, isReadByAdmin: 1, readBy: 1 } })
                .toArray();
            const ops = [];
            for (const m of existingMsgs) {
                const senderId = m.senderId ? m.senderId.toString() : '';
                const readBy = (0, dashboardChatHelpers_1.normalizeReadBy)(m.readBy);
                const alreadyInReadBy = Boolean(viewer.userId && readBy.some((r) => r.userId === viewer.userId));
                const shouldAddViewer = Boolean(viewer.userId && senderId !== viewer.userId && !alreadyInReadBy);
                const shouldSetAdminRead = isAdminViewer && !m.isReadByAdmin;
                if (!shouldAddViewer && !shouldSetAdminRead)
                    continue;
                const nextReadBy = shouldAddViewer
                    ? [
                        ...readBy,
                        {
                            userId: viewer.userId,
                            userName: viewer.userName,
                            userRole: viewer.userRole,
                            seenAt: now
                        }
                    ]
                    : readBy;
                const setFields = { readBy: nextReadBy, updatedAt: now };
                if (shouldSetAdminRead) {
                    setFields.isReadByAdmin = true;
                    setFields.readAt = now;
                }
                ops.push({
                    updateOne: {
                        filter: { _id: m._id },
                        update: { $set: setFields }
                    }
                });
            }
            if (ops.length > 0) {
                await db.collection('ProductMessage').bulkWrite(ops);
                updatedCount = ops.length;
            }
        }
        else {
            const existingMsgs = await index_1.prisma.productMessage.findMany({
                where: {
                    OR: [{ projectId: targetProjectId }, { slabId }]
                }
            });
            for (const m of existingMsgs) {
                const senderId = m.senderId ? String(m.senderId) : '';
                const readBy = (0, dashboardChatHelpers_1.normalizeReadBy)(m.readBy);
                const alreadyInReadBy = Boolean(viewer.userId && readBy.some((r) => r.userId === viewer.userId));
                const shouldAddViewer = Boolean(viewer.userId && senderId !== viewer.userId && !alreadyInReadBy);
                const shouldSetAdminRead = isAdminViewer && !m.isReadByAdmin;
                if (!shouldAddViewer && !shouldSetAdminRead)
                    continue;
                const nextReadBy = shouldAddViewer
                    ? [
                        ...readBy,
                        {
                            userId: viewer.userId,
                            userName: viewer.userName,
                            userRole: viewer.userRole,
                            seenAt: now
                        }
                    ]
                    : readBy;
                await index_1.prisma.productMessage.update({
                    where: { id: m.id },
                    data: {
                        readBy: nextReadBy,
                        ...(shouldSetAdminRead ? { isReadByAdmin: true, readAt: now } : {})
                    }
                });
                updatedCount += 1;
            }
        }
        fastCache_1.fastCache.invalidate('chat_rooms_');
        fastCache_1.fastCache.invalidate('chat_alerts_');
        res.json({
            success: true,
            updatedCount
        });
    }
    catch (error) {
        console.error('Error marking product messages read:', error);
        res.status(500).json({ message: error.message || 'Failed to update read status' });
    }
});
exports.default = router;
//# sourceMappingURL=productChatRoutes.js.map