interface VapidConfigData {
    publicKey: string;
    privateKey: string;
    subject: string;
}
export declare const ensureVapidReady: () => Promise<VapidConfigData>;
export declare const getPublicVapidKey: () => Promise<{
    publicKey: string;
    subject: string;
}>;
export declare const saveUserPushSubscription: ({ userId, userRole, subscription, userAgent }: {
    userId: string;
    userRole: string;
    subscription: any;
    userAgent?: string;
}) => Promise<void>;
export declare const removeUserPushSubscription: ({ userId, endpoint }: {
    userId: string;
    endpoint?: string;
}) => Promise<void>;
export declare const getSubscriptionCountForUser: (userId: string) => Promise<number>;
export declare const sendChatPushNotifications: ({ projectId, slabId, senderId, senderName, message, attachments }: {
    projectId: string;
    slabId: string;
    senderId?: string | null;
    senderName: string;
    senderRole?: string;
    message: string;
    attachments?: string[];
}) => Promise<void>;
export declare const sendTestPushToUser: (userId: string, userRole: string) => Promise<{
    sent: number;
    failed: number;
    totalSubscriptions: number;
    unreadCount: number;
} | {
    totalSubscriptions: number;
    unreadCount: number;
    sent: number;
    failed: number;
    pruned: number;
}>;
export {};
//# sourceMappingURL=pushService.d.ts.map