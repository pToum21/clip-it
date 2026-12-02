export type StoredObject = {
    key: string;
    bucket: string;
};
export declare function objectStorageEnabled(): boolean;
export declare function uploadFileToStorage(input: {
    key: string;
    filePath: string;
    contentType?: string;
}): Promise<StoredObject | null>;
export declare function downloadStorageObject(key: string): Promise<Buffer | null>;
