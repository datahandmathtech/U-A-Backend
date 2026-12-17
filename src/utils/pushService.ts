import * as webpush from 'web-push';
import mongoose from 'mongoose';
import { prisma } from '../index';
import { getUnreadCountsForUsers, toIdCandidates } from './chatRoomQueries';

interface VapidConfigData {
  publicKey: string;
  privateKey: string;
  subject: string;
}

const DEFAULT_VAPID_SUBJECT = process.env.VAPID_SUBJECT || 'mailto:admin@unnatiarts.com';
let cachedVapid: VapidConfigData | null = null;
let vapidInitPromise: Promise<VapidConfigData> | null = null;

const loadOrCreateVapidConfig = async (): Promise<VapidConfigData> => {
  if (cachedVapid) return cachedVapid;

  const envPub = (process.env.VAPID_PUBLIC_KEY || '').trim();
  const envPriv = (process.env.VAPID_PRIVATE_KEY || '').trim();
  if (envPub && envPriv) {
    cachedVapid = {
      publicKey: envPub,
      privateKey: envPriv,
      subject: DEFAULT_VAPID_SUBJECT
    };
    webpush.setVapidDetails(cachedVapid.subject, cachedVapid.publicKey, cachedVapid.privateKey);
    return cachedVapid;
  }

  let db = mongoose.connection?.db;
  if (!db && mongoose.connection.readyState !== 1) {
    await mongoose.connection.asPromise().catch(() => {});
    db = mongoose.connection?.db;
  }

  if (db) {
    const col = db.collection('PushConfig');
    const existing = await col.findOne({ key: 'vapid_default' });
    if (existing?.publicKey && existing?.privateKey) {
      cachedVapid = {
        publicKey: String(existing.publicKey),
        privateKey: String(existing.privateKey),
        subject: String(existing.subject || DEFAULT_VAPID_SUBJECT)
      };
      webpush.setVapidDetails(cachedVapid.subject, cachedVapid.publicKey, cachedVapid.privateKey);
      return cachedVapid;
    }

    const keys = webpush.generateVAPIDKeys();
    const now = new Date();
    await col.updateOne(
      { key: 'vapid_default' },
      {
        $setOnInsert: {
          key: 'vapid_default',
          publicKey: keys.publicKey,
          privateKey: keys.privateKey,
          subject: DEFAULT_VAPID_SUBJECT,
          createdAt: now,
          updatedAt: now
        }
      },
      { upsert: true }
    );

    const saved = await col.findOne({ key: 'vapid_default' });
    cachedVapid = {
      publicKey: String(saved?.publicKey || keys.publicKey),
      privateKey: String(saved?.privateKey || keys.privateKey),
      subject: String(saved?.subject || DEFAULT_VAPID_SUBJECT)
    };
    webpush.setVapidDetails(cachedVapid.subject, cachedVapid.publicKey, cachedVapid.privateKey);
    return cachedVapid;
  }

  const keys = webpush.generateVAPIDKeys();
  const saved = await (prisma as any).pushConfig.upsert({
    where: { key: 'vapid_default' },
    update: {},
    create: {
      key: 'vapid_default',
      publicKey: keys.publicKey,
      privateKey: keys.privateKey,
      subject: DEFAULT_VAPID_SUBJECT
    }
  });
  cachedVapid = {
    publicKey: saved.publicKey,
    privateKey: saved.privateKey,
    subject: saved.subject
  };
  webpush.setVapidDetails(cachedVapid.subject, cachedVapid.publicKey, cachedVapid.privateKey);
  return cachedVapid;
};

export const ensureVapidReady = async (): Promise<VapidConfigData> => {
  if (cachedVapid) return cachedVapid;
  if (!vapidInitPromise) {
    vapidInitPromise = loadOrCreateVapidConfig().finally(() => {
      vapidInitPromise = null;
    });
  }
  return vapidInitPromise;
};

export const getPublicVapidKey = async () => {
  const cfg = await ensureVapidReady();
  return { publicKey: cfg.publicKey, subject: cfg.subject };
};

export const saveUserPushSubscription = async ({
  userId,
  userRole,
  subscription,
  userAgent
}: {
  userId: string;
  userRole: string;
  subscription: any;
  userAgent?: string;
}) => {
  const endpoint = String(subscription?.endpoint || '').trim();
  const p256dh = String(subscription?.keys?.p256dh || '').trim();
  const auth = String(subscription?.keys?.auth || '').trim();

  if (!endpoint || !p256dh || !auth || !userId) {
    throw new Error('Valid push subscription endpoint and encryption keys are required.');
  }

  let db = mongoose.connection?.db;
  if (!db && mongoose.connection.readyState !== 1) {
    await mongoose.connection.asPromise().catch(() => {});
    db = mongoose.connection?.db;
  }

  const now = new Date();
  if (db) {
    const uidValue = mongoose.Types.ObjectId.isValid(userId) ? new mongoose.Types.ObjectId(userId) : userId;
    await db.collection('PushSubscription').updateOne(
      { endpoint },
      {
        $set: {
          userId: uidValue,
          userRole: String(userRole || 'employee'),
          endpoint,
          p256dh,
          auth,
          userAgent: userAgent ? String(userAgent).slice(0, 300) : '',
          updatedAt: now
        },
        $setOnInsert: {
          createdAt: now
        }
      },
      { upsert: true }
    );
    return;
  }

  await (prisma as any).pushSubscription.upsert({
    where: { endpoint },
    update: {
      userId,
      userRole: String(userRole || 'employee'),
      p256dh,
      auth,
      userAgent: userAgent ? String(userAgent).slice(0, 300) : null
    },
    create: {
      userId,
      userRole: String(userRole || 'employee'),
      endpoint,
      p256dh,
      auth,
      userAgent: userAgent ? String(userAgent).slice(0, 300) : null
    }
  });
};

export const removeUserPushSubscription = async ({
  userId,
  endpoint
}: {
  userId: string;
  endpoint?: string;
}) => {
  const db = mongoose.connection?.db;
  if (db) {
    if (endpoint) {
      await db.collection('PushSubscription').deleteMany({
        endpoint: String(endpoint),
        userId: { $in: toIdCandidates(userId) }
      });
    } else if (userId) {
      await db.collection('PushSubscription').deleteMany({
        userId: { $in: toIdCandidates(userId) }
      });
    }
    return;
  }

  if (endpoint) {
    await (prisma as any).pushSubscription.deleteMany({
      where: { endpoint: String(endpoint), userId }
    });
  } else if (userId) {
    await (prisma as any).pushSubscription.deleteMany({
      where: { userId }
    });
  }
};

export const getSubscriptionCountForUser = async (userId: string): Promise<number> => {
  if (!userId) return 0;
  const db = mongoose.connection?.db;
  if (db) {
    return db.collection('PushSubscription').countDocuments({
      userId: { $in: toIdCandidates(userId) }
    });
  }
  return (prisma as any).pushSubscription.count({ where: { userId } });
};

const deleteStaleEndpoints = async (endpoints: string[]) => {
  if (endpoints.length === 0) return;
  try {
    const db = mongoose.connection?.db;
    if (db) {
      await db.collection('PushSubscription').deleteMany({ endpoint: { $in: endpoints } });
    } else {
      await (prisma as any).pushSubscription.deleteMany({ where: { endpoint: { in: endpoints } } });
    }
  } catch (err) {
    console.warn('Could not prune expired push endpoints:', err);
  }
};

const resolveProjectDisplayForPush = async (db: any, projectId: string): Promise<{ roomLabel: string; workOrderId: string }> => {
  if (!projectId) return { roomLabel: 'Unnati Chat', workOrderId: '' };
  try {
    let proj: any = null;
    if (db && mongoose.Types.ObjectId.isValid(projectId)) {
      proj = await db.collection('Project').findOne(
        { _id: new mongoose.Types.ObjectId(projectId) },
        { projection: { projectId: 1, name: 1, clientName: 1 } }
      );
    } else {
      proj = await prisma.project.findUnique({
        where: { id: projectId },
        select: { projectId: true, name: true, clientName: true }
      });
    }
    if (!proj) return { roomLabel: 'Unnati Chat', workOrderId: '' };
    const primary = proj.clientName || proj.name || 'Work Order';
    const workOrderId = proj.projectId ? String(proj.projectId) : '';
    const roomLabel = workOrderId ? `${primary} [${workOrderId}]` : primary;
    return { roomLabel, workOrderId };
  } catch {
    return { roomLabel: 'Unnati Chat', workOrderId: '' };
  }
};

const deliverWebPushBatch = async (
  subscriptions: Array<{ endpoint: string; p256dh: string; auth: string; userId: string }>,
  buildPayload: (sub: { endpoint: string; p256dh: string; auth: string; userId: string }) => Record<string, any>
) => {
  const cfg = await ensureVapidReady();
  const staleEndpoints: string[] = [];
  let sent = 0;
  let failed = 0;

  await Promise.allSettled(
    subscriptions.map(async (sub) => {
      try {
        const payloadStr = JSON.stringify(buildPayload(sub));
        await webpush.sendNotification(
          {
            endpoint: sub.endpoint,
            keys: {
              p256dh: sub.p256dh,
              auth: sub.auth
            }
          },
          payloadStr,
          {
            TTL: 86400,
            urgency: 'high',
            vapidDetails: {
              subject: cfg.subject,
              publicKey: cfg.publicKey,
              privateKey: cfg.privateKey
            }
          }
        );
        sent += 1;
      } catch (err: any) {
        failed += 1;
        const statusCode = err?.statusCode;
        if (statusCode === 404 || statusCode === 410) {
          staleEndpoints.push(sub.endpoint);
        } else {
          console.warn('Web Push send error:', statusCode || err?.message || err);
        }
      }
    })
  );

  if (staleEndpoints.length > 0) {
    await deleteStaleEndpoints(staleEndpoints);
  }

  return { sent, failed, pruned: staleEndpoints.length };
};

export const sendChatPushNotifications = async ({
  projectId,
  slabId,
  senderId,
  senderName,
  message,
  attachments = []
}: {
  projectId: string;
  slabId: string;
  senderId?: string | null;
  senderName: string;
  senderRole?: string;
  message: string;
  attachments?: string[];
}) => {
  try {
    const db = mongoose.connection?.db;
    let rawSubs: any[] = [];
    if (db) {
      rawSubs = await db.collection('PushSubscription').find({}).toArray();
    } else {
      rawSubs = await (prisma as any).pushSubscription.findMany();
    }

    const senderIdStr = senderId ? String(senderId) : '';
    const candidateSubs = rawSubs
      .map((s) => ({
        userId: s.userId ? s.userId.toString() : '',
        userRole: String(s.userRole || 'employee'),
        endpoint: String(s.endpoint || ''),
        p256dh: String(s.p256dh || ''),
        auth: String(s.auth || '')
      }))
      .filter((s) => s.endpoint && s.p256dh && s.auth && s.userId && s.userRole !== 'worker' && s.userId !== senderIdStr);

    if (candidateSubs.length === 0) return;

    const uniqueRecipientsMap = new Map<string, { userId: string; userRole: string }>();
    for (const s of candidateSubs) {
      if (!uniqueRecipientsMap.has(s.userId)) {
        uniqueRecipientsMap.set(s.userId, { userId: s.userId, userRole: s.userRole });
      }
    }

    const [{ roomLabel }, unreadMap] = await Promise.all([
      resolveProjectDisplayForPush(db, projectId),
      getUnreadCountsForUsers(db, Array.from(uniqueRecipientsMap.values()))
    ]);

    const rawText = (message || '').trim() || (attachments.length > 0 ? '📷 Photo attachment' : 'New message');
    const preview = rawText.length > 140 ? `${rawText.slice(0, 137)}...` : rawText;

    await deliverWebPushBatch(candidateSubs, (sub) => {
      const unreadCount = unreadMap.get(sub.userId) ?? 1;
      return {
        type: 'UNNATI_CHAT_MESSAGE',
        title: `Unnati Chat • ${roomLabel}`,
        body: `${senderName || 'Team'}: ${preview}`,
        icon: '/pwa-192x192.png',
        badge: '/pwa-192x192.png',
        tag: `unnati-chat-${projectId || slabId || 'room'}`,
        unreadCount: Math.max(1, unreadCount),
        projectId,
        slabId,
        url: `/?openChat=1&projectId=${encodeURIComponent(projectId)}&slabId=${encodeURIComponent(slabId)}`,
        timestamp: Date.now()
      };
    });
  } catch (err) {
    console.error('Failed to broadcast Unnati Chat web push notifications:', err);
  }
};

export const sendTestPushToUser = async (userId: string, userRole: string) => {
  const db = mongoose.connection?.db;
  let rawSubs: any[] = [];
  if (db) {
    rawSubs = await db.collection('PushSubscription').find({ userId: { $in: toIdCandidates(userId) } }).toArray();
  } else {
    rawSubs = await (prisma as any).pushSubscription.findMany({ where: { userId } });
  }

  const subs = rawSubs
    .map((s) => ({
      userId: s.userId ? s.userId.toString() : userId,
      endpoint: String(s.endpoint || ''),
      p256dh: String(s.p256dh || ''),
      auth: String(s.auth || '')
    }))
    .filter((s) => s.endpoint && s.p256dh && s.auth);

  const unreadMap = await getUnreadCountsForUsers(db, [{ userId, userRole }]);
  const realUnread = unreadMap.get(userId) ?? 0;

  if (subs.length === 0) {
    return { sent: 0, failed: 0, totalSubscriptions: 0, unreadCount: realUnread };
  }

  const badgeToShow = realUnread > 0 ? realUnread : 1;
  const result = await deliverWebPushBatch(subs, () => ({
    type: 'UNNATI_CHAT_TEST',
    title: 'Unnati Chat • Mobile Alerts Ready',
    body:
      realUnread > 0
        ? `Push notifications active! You have ${realUnread} unread chat message${realUnread === 1 ? '' : 's'}.`
        : 'Push notifications & app icon badge are active on this device.',
    icon: '/pwa-192x192.png',
    badge: '/pwa-192x192.png',
    tag: 'unnati-chat-test',
    unreadCount: badgeToShow,
    projectId: '',
    slabId: '',
    url: '/?openChat=1',
    timestamp: Date.now()
  }));

  return {
    ...result,
    totalSubscriptions: subs.length,
    unreadCount: realUnread
  };
};
