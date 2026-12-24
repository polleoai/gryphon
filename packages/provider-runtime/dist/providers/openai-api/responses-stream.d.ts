/**
 * One model request over OpenAI's Responses API, for a tool loop that thinks in
 * chat messages.
 *
 * From GPT-5.4 on, OpenAI's older interface (Chat Completions) takes function
 * tools only with reasoning switched off, and GPT-6 Astra and GPT-6.1 Sol can't
 * switch it off (OpenAI's docs, read 2026-12-23). Gryphon offers its tools with
 * every message, so every request goes this way. The history, the permission
 * checks, prices and budgets stay in the shape they had.
 */
import type OpenAI from "openai";
type ChatParams = Parameters<OpenAI["chat"]["completions"]["stream"]>[0];
export interface ModelStream {
    on(event: "content", fn: (delta: string, snapshot: string) => void): unknown;
    on(event: "error", fn: (err: Error) => void): unknown;
    abort(): void;
    finalChatCompletion(): Promise<OpenAI.Chat.Completions.ChatCompletion>;
}
/** The model's items for a history entry, hidden from anything that copies or saves it. */
export declare function keepItems(from: object, to: object): void;
export declare function streamModel(client: OpenAI, params: ChatParams): ModelStream;
export {};
