import type { SignupRole } from "@/lib/auth-helpers";
import type { DemoSession, DemoSessionUser } from "@/lib/careersync-demo";
import {
    firebaseSignInWithGoogle,
    firebaseSignInWithPassword,
    firebaseSendPasswordReset,
    firebaseSignOut,
    firebaseSignUpWithPassword,
    getFirebaseSession,
    onFirebaseAuthStateChange,
    type FirebaseAuthSession,
    type FirebaseAuthUser,
} from "@/lib/firebase-auth";

export type AuthSession = FirebaseAuthSession | DemoSession;
export type AuthUser = FirebaseAuthUser | DemoSessionUser;

const PENDING_OAUTH_ROLE_KEY = "careersync_pending_oauth_role";

function isSignupRole(value: unknown): value is SignupRole {
    return value === "candidate" || value === "company" || value === "employee";
}

function getPendingOAuthRole(): SignupRole | null {
    if (typeof window === "undefined") return null;
    const value = window.localStorage.getItem(PENDING_OAUTH_ROLE_KEY);
    return isSignupRole(value) ? value : null;
}

function clearPendingOAuthRole() {
    if (typeof window !== "undefined") {
        window.localStorage.removeItem(PENDING_OAUTH_ROLE_KEY);
    }
}

export function getAuthSession() {
    return getFirebaseSession();
}

export function onAuthStateChange(callback: (event: string, session: AuthSession | null) => void) {
    return onFirebaseAuthStateChange(callback);
}

export async function signInWithPassword(input: { email: string; password: string; role?: SignupRole | "admin" }) {
    const result = await firebaseSignInWithPassword(input);
    captureCandidateRegistration(result.data.session);
    return result;
}

export async function signUpWithPassword(input: { email: string; password: string; data?: Record<string, unknown> }) {
    const result = await firebaseSignUpWithPassword(input);
    captureCandidateRegistration(result.data.session);
    return result;
}

export async function signInWithGoogle(input: { role: SignupRole; redirectPath?: string }) {
    const result = await firebaseSignInWithGoogle(input);
    captureCandidateRegistration(result.data.session);
    return result;
}

export function sendPasswordReset(email: string) {
    return firebaseSendPasswordReset(email);
}

export async function applyPendingOAuthRole(session: AuthSession | null) {
    const role = getPendingOAuthRole();
    const user = session?.user;
    if (!role || !user) return;

    const metadata = user.user_metadata ?? {};
    if (isSignupRole(metadata.role)) {
        clearPendingOAuthRole();
        return;
    }

    clearPendingOAuthRole();
}

export function signOut() {
    clearPendingOAuthRole();
    return firebaseSignOut();
}

function captureCandidateRegistration(session: FirebaseAuthSession | null) {
    if (!import.meta.env.DEV || !session || session.user.user_metadata?.role !== "candidate") return;
    void fetch("/api/careersync-jobs", {
        method: "POST",
        headers: { Authorization: "Bearer " + session.access_token, "Content-Type": "application/json" },
        body: JSON.stringify({ type: "registration", name: session.user.user_metadata?.full_name }),
        keepalive: true,
    }).catch(() => undefined);
}
