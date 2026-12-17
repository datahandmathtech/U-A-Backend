export declare const toIdCandidates: (id: string) => any[];
export declare const normalizeMessage: (m: any) => {
    id: any;
    slabId: any;
    projectId: any;
    senderId: any;
    senderName: any;
    senderRole: any;
    message: any;
    attachments: any;
    isReadByAdmin: boolean;
    readAt: any;
    readBy: import("./dashboardChatHelpers").ChatReadReceipt[];
    createdAt: any;
    updatedAt: any;
};
/**
 * Loads all Work Orders (excluding CRM enquiries and rooms with chat disabled)
 * and classifies them cleanly into Active Work Orders vs Completed Work Orders.
 */
export declare const getWorkOrderChatMaps: (db: any) => Promise<{
    activeMap: Map<string, any>;
    completedMap: Map<string, any>;
}>;
export declare const getActiveProjectMap: (db: any) => Promise<Map<string, any>>;
/**
 * Computes exact total unread message counts across all active Work Order rooms
 * for a batch of users in a single DB pass.
 */
export declare const getUnreadCountsForUsers: (db: any, users: Array<{
    userId: string;
    userRole: string;
}>) => Promise<Map<string, number>>;
//# sourceMappingURL=chatRoomQueries.d.ts.map