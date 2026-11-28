import type {ParticipantContext} from "./participation.js";
export interface LoginSession {token: string; csrf: string; expiresAt: number}
export interface PublicAttempt {id: string; status: "draft" | "completed"; revision: number; current_item_id: string}
export interface ParticipantForm {id: string; version: string; title?:string; instruction?:string; presentation?:{id:string;version:string}; rules?:{require_all?:boolean;quota?:Record<string,number>}; items: {id: string; number: number; text?:string; options: {value: string; text: string}[]}[]}
export interface ParticipantGateway {
  login(input: unknown): Promise<LoginSession>;
  session(token: string): Promise<{context: ParticipantContext; csrf: string; attempts: PublicAttempt[]; code: string | null}>;
  // Authentication only: no attempts read, audit or last_seen update.
  auth?(token: string): Promise<{context: ParticipantContext; csrf: string}>;
  logout(token: string, csrf: string): Promise<void>;
  assertCsrf(token: string, csrf: string): void;
  form(token: string, attemptId: string): Promise<ParticipantForm>;
  denied(token: string, reason: string): Promise<void>;
}
