import { google } from "googleapis";
import type { OAuthTokens } from "@clipsey/db";
export declare function youtubeOAuthConfigured(): boolean;
export declare function getYoutubeOAuthClient(redirectUri?: string): InstanceType<typeof google.auth.OAuth2>;
export declare function getYoutubeAuthUrl(state: string): string;
export declare function exchangeYoutubeCode(code: string): Promise<{
    oauthTokens: OAuthTokens;
    channelId: string | null;
    handle: string | null;
    title: string | null;
}>;
export declare function publishYoutubeShort(input: {
    tokens: OAuthTokens;
    filePath: string;
    title: string;
    description?: string;
}): Promise<{
    videoId: string | null;
    tokens: {
        accessToken: string;
        refreshToken: string | undefined;
        expiryDate: number | undefined;
        scope: string | undefined;
        tokenType: string | undefined;
    };
}>;
