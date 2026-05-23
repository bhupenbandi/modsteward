export interface RemovalRecord {
    contentId: string;
    contentType: 'post' | 'comment';
    title: string | null;
    body: string;
    author: string;
    removedBy: string;
    removedAt: number;
    citedRule: string | null;
    subredditName: string;
    noteWritten: boolean;
    permalink: string;
}
export interface ModStewardSettings {
    removalScribeEnabled: boolean;
    includeBodyInNote: boolean;
}
export interface HandlerContext {
    redis: {
        get(key: string): Promise<string | undefined>;
        set(key: string, value: string, opts?: object): Promise<unknown>;
    };
    reddit: {
        getPostById(id: string): Promise<{
            title: string;
            body: string | undefined;
            authorName: string;
            permalink: string;
        }>;
        getCommentById(id: string): Promise<{
            body: string;
            authorName: string;
            permalink: string;
        }>;
        addModNote(opts: {
            subreddit: string;
            user: string;
            note: string;
            label?: string;
        }): Promise<unknown>;
    };
}
//# sourceMappingURL=index.d.ts.map