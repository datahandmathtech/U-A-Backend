"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.getUnreadCountsForUsers = exports.getActiveProjectMap = exports.getWorkOrderChatMaps = exports.normalizeMessage = exports.toIdCandidates = void 0;
const mongoose_1 = __importDefault(require("mongoose"));
const index_1 = require("../index");
const fastCache_1 = require("./fastCache");
const dashboardChatHelpers_1 = require("./dashboardChatHelpers");
const toIdCandidates = (id) => {
    const candidates = [String(id)];
    if (mongoose_1.default.Types.ObjectId.isValid(id)) {
        candidates.push(new mongoose_1.default.Types.ObjectId(id));
    }
    return candidates;
};
exports.toIdCandidates = toIdCandidates;
const normalizeMessage = (m) => ({
    id: m._id ? m._id.toString() : String(m.id),
    slabId: m.slabId ? m.slabId.toString() : '',
    projectId: m.projectId ? m.projectId.toString() : '',
    senderId: m.senderId ? m.senderId.toString() : null,
    senderName: m.senderName || 'Staff User',
    senderRole: m.senderRole || 'employee',
    message: m.message || '',
    attachments: Array.isArray(m.attachments) ? m.attachments : [],
    isReadByAdmin: Boolean(m.isReadByAdmin),
    readAt: m.readAt || null,
    readBy: (0, dashboardChatHelpers_1.normalizeReadBy)(m.readBy),
    createdAt: m.createdAt || new Date(),
    updatedAt: m.updatedAt || m.createdAt || new Date()
});
exports.normalizeMessage = normalizeMessage;
const toProjectRoomMeta = (id, p, firstSlabId) => ({
    id,
    projectId: p.projectId || '',
    name: p.name || 'Work Order',
    clientName: p.clientName || p.name || 'Client Room',
    status: p.status || 'production',
    customerPhoto: p.customerPhoto || '',
    firstSlabId: firstSlabId || id,
    createdAt: p.createdAt,
    updatedAt: p.updatedAt
});
/**
 * Loads all Work Orders (excluding CRM enquiries and rooms with chat disabled)
 * and classifies them cleanly into Active Work Orders vs Completed Work Orders.
 */
const getWorkOrderChatMaps = async (db) => {
    const cachedMaps = fastCache_1.fastCache.get('work_order_chat_maps_v1');
    if (cachedMaps) {
        return {
            activeMap: new Map(cachedMaps.activeEntries),
            completedMap: new Map(cachedMaps.completedEntries)
        };
    }
    const activeMap = new Map();
    const completedMap = new Map();
    const firstSlabMap = new Map();
    const closedIds = new Set();
    const workOrderStatusesArray = Array.from(dashboardChatHelpers_1.WORK_ORDER_CHAT_PROJECT_STATUSES);
    if (db) {
        const [rawProjects, rawClosures, rawSlabs, rawPieces, rawLogs] = await Promise.all([
            db.collection('Project')
                .find({ status: { $in: workOrderStatusesArray }, hasChatRoom: { $ne: false } }, {
                projection: {
                    projectId: 1,
                    name: 1,
                    clientName: 1,
                    status: 1,
                    customerPhoto: 1,
                    hasChatRoom: 1,
                    progressPercentage: 1,
                    createdAt: 1,
                    updatedAt: 1
                }
            })
                .sort({ updatedAt: -1 })
                .toArray(),
            db.collection('ProjectClosure').find({}, { projection: { projectId: 1, status: 1 } }).toArray(),
            db.collection('Slab').find({}, { projection: { projectId: 1, status: 1, requiredStages: 1 } }).toArray(),
            db.collection('Piece').find({}, { projection: { slabId: 1, stage: 1, status: 1, pieceNumber: 1, productName: 1, size: 1 } }).toArray(),
            db.collection('PieceLog').find({}, { projection: { pieceId: 1, stage: 1, status: 1, approvalStatus: 1 } }).toArray()
        ]);
        for (const c of rawClosures) {
            if (c.projectId && (!c.status || c.status === 'closed')) {
                closedIds.add(c.projectId.toString());
            }
        }
        const slabsByProject = new Map();
        for (const s of rawSlabs) {
            const pId = s.projectId ? s.projectId.toString() : '';
            if (!pId)
                continue;
            if (!firstSlabMap.has(pId)) {
                firstSlabMap.set(pId, s._id.toString());
            }
            if (!slabsByProject.has(pId))
                slabsByProject.set(pId, []);
            slabsByProject.get(pId).push(s);
        }
        const piecesBySlab = new Map();
        for (const pc of rawPieces) {
            const sId = pc.slabId ? pc.slabId.toString() : '';
            if (!sId)
                continue;
            if (!piecesBySlab.has(sId))
                piecesBySlab.set(sId, []);
            piecesBySlab.get(sId).push(pc);
        }
        const logsByPiece = new Map();
        for (const lg of rawLogs) {
            const pcId = lg.pieceId ? lg.pieceId.toString() : '';
            if (!pcId)
                continue;
            if (!logsByPiece.has(pcId))
                logsByPiece.set(pcId, []);
            logsByPiece.get(pcId).push(lg);
        }
        for (const p of rawProjects) {
            const pId = p._id.toString();
            const projSlabs = slabsByProject.get(pId) || [];
            const classification = (0, dashboardChatHelpers_1.classifyWorkOrderForChat)(p, closedIds, projSlabs, piecesBySlab, logsByPiece);
            if (classification === 'excluded')
                continue;
            const meta = toProjectRoomMeta(pId, p, firstSlabMap.get(pId) || pId);
            if (classification === 'completed') {
                completedMap.set(pId, meta);
            }
            else {
                activeMap.set(pId, meta);
            }
        }
        fastCache_1.fastCache.set('work_order_chat_maps_v1', {
            activeEntries: Array.from(activeMap.entries()),
            completedEntries: Array.from(completedMap.entries())
        }, 60);
        return { activeMap, completedMap };
    }
    const projects = await index_1.prisma.project.findMany({
        where: {
            status: { in: workOrderStatusesArray }
        },
        select: {
            id: true,
            projectId: true,
            name: true,
            clientName: true,
            status: true,
            customerPhoto: true,
            hasChatRoom: true,
            progressPercentage: true,
            createdAt: true,
            updatedAt: true,
            projectClosure: { select: { id: true, status: true } },
            slabs: {
                select: {
                    id: true,
                    status: true,
                    requiredStages: true,
                    pieces: {
                        select: {
                            id: true,
                            stage: true,
                            status: true,
                            logs: {
                                select: {
                                    stage: true,
                                    status: true
                                }
                            }
                        }
                    }
                }
            }
        },
        orderBy: { updatedAt: 'desc' }
    });
    for (const p of projects) {
        if (p.projectClosure && (!p.projectClosure.status || p.projectClosure.status === 'closed')) {
            closedIds.add(p.id);
        }
        const classification = (0, dashboardChatHelpers_1.classifyWorkOrderForChat)(p, closedIds, p.slabs || []);
        if (classification === 'excluded')
            continue;
        const meta = toProjectRoomMeta(p.id, p, p.slabs?.[0]?.id || p.id);
        if (classification === 'completed') {
            completedMap.set(p.id, meta);
        }
        else {
            activeMap.set(p.id, meta);
        }
    }
    fastCache_1.fastCache.set('work_order_chat_maps_v1', {
        activeEntries: Array.from(activeMap.entries()),
        completedEntries: Array.from(completedMap.entries())
    }, 60);
    return { activeMap, completedMap };
};
exports.getWorkOrderChatMaps = getWorkOrderChatMaps;
const getActiveProjectMap = async (db) => {
    const { activeMap } = await (0, exports.getWorkOrderChatMaps)(db);
    return activeMap;
};
exports.getActiveProjectMap = getActiveProjectMap;
/**
 * Computes exact total unread message counts across all active Work Order rooms
 * for a batch of users in a single DB pass.
 */
const getUnreadCountsForUsers = async (db, users) => {
    const counts = new Map();
    for (const u of users) {
        counts.set(u.userId, 0);
    }
    if (users.length === 0)
        return counts;
    const activeMap = await (0, exports.getActiveProjectMap)(db);
    const activeProjectIds = Array.from(activeMap.keys());
    if (activeProjectIds.length === 0)
        return counts;
    let messages = [];
    if (db) {
        const candidateIds = activeProjectIds.flatMap((id) => (0, exports.toIdCandidates)(id));
        const rawMsgs = await db.collection('ProductMessage')
            .find({ projectId: { $in: candidateIds } }, { projection: { projectId: 1, slabId: 1, senderId: 1, senderRole: 1, isReadByAdmin: 1, readBy: 1 } })
            .toArray();
        messages = rawMsgs.map(exports.normalizeMessage);
    }
    else {
        const rawMsgs = await index_1.prisma.productMessage.findMany({
            where: { projectId: { in: activeProjectIds } },
            select: {
                id: true,
                projectId: true,
                slabId: true,
                senderId: true,
                senderRole: true,
                isReadByAdmin: true,
                readBy: true
            }
        });
        messages = rawMsgs.map(exports.normalizeMessage);
    }
    for (const u of users) {
        let unread = 0;
        for (const msg of messages) {
            if ((0, dashboardChatHelpers_1.isMessageUnreadForViewer)(msg, u.userId, u.userRole)) {
                unread += 1;
            }
        }
        counts.set(u.userId, unread);
    }
    return counts;
};
exports.getUnreadCountsForUsers = getUnreadCountsForUsers;
//# sourceMappingURL=chatRoomQueries.js.map