import {
  createContext,
  useContext,
  useEffect,
  useState,
  type ReactNode,
  useCallback,
  useRef,
} from 'react';

import type { Session } from '@supabase/supabase-js';

import { supabase } from '@/lib/supabase';
import type { Profile, Role } from '@/types';
import { friendlyAuthError } from '@/lib/errors';

interface AuthState {
  session: Session | null;
  profile: Profile | null;
  loading: boolean;
  passwordRecovery: boolean;
  signIn: (email: string, password: string) => Promise<{ error: string | null }>;
  updatePassword: (password: string) => Promise<{ error: string | null }>;
  finishPasswordRecovery: () => void;
  signOut: () => Promise<void>;
}

const AuthContext = createContext<AuthState | undefined>(undefined);

function withTimeout<T>(promise: PromiseLike<T>, message: string, timeoutMs = 8000): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timeoutId = setTimeout(() => reject(new Error(message)), timeoutMs);
    Promise.resolve(promise).then(
      (value) => {
        clearTimeout(timeoutId);
        resolve(value);
      },
      (error) => {
        clearTimeout(timeoutId);
        reject(error);
      },
    );
  });
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [loading, setLoading] = useState(true);
  const [passwordRecovery, setPasswordRecovery] = useState(false);
  const authRevision = useRef(0);

  const loadProfile = useCallback(async (uid: string): Promise<Profile | null> => {
    try {
      const result = await withTimeout(
        supabase.from('profiles').select('*').eq('id', uid).maybeSingle(),
        'Timeout ao carregar profile',
      );

      if (result.error) {
        console.error('MOVSAT AUTH: erro no profile:', result.error.message);
        return null;
      }

      return result.data as Profile | null;
    } catch (error) {
      console.error('MOVSAT AUTH: falha ao carregar profile:', error);
      return null;
    }
  }, []);

  const initializeAuth = useCallback(async () => {
    const revisionAtStart = authRevision.current;

    try {
      const result = await withTimeout(
        supabase.auth.getSession(),
        'Timeout ao obter sessão do Supabase',
      );

      // Um evento de autenticação mais recente já assumiu o controle do estado.
      if (revisionAtStart !== authRevision.current) return;

      const currentSession = result.data.session;
      setSession(currentSession);

      if (currentSession?.user) {
        const currentProfile = await loadProfile(currentSession.user.id);
        if (revisionAtStart !== authRevision.current) return;
        setProfile(currentProfile);
      } else {
        setProfile(null);
      }
    } catch (error) {
      if (revisionAtStart !== authRevision.current) return;
      console.error('MOVSAT AUTH: erro na inicialização:', error);
      setSession(null);
      setProfile(null);
    } finally {
      if (revisionAtStart === authRevision.current) setLoading(false);
    }
  }, [loadProfile]);

  useEffect(() => {
    let mounted = true;
    void initializeAuth();

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((event, currentSession) => {
      if (!mounted) return;

      const revision = ++authRevision.current;

      if (event === 'PASSWORD_RECOVERY') setPasswordRecovery(true);

      setSession(currentSession);
      if (!currentSession?.user) {
        setProfile(null);
        setLoading(false);
        return;
      }

      setLoading(true);
      // Evita executar consultas Supabase diretamente dentro do callback de auth.
      setTimeout(() => {
        if (!mounted || revision !== authRevision.current) return;
        void loadProfile(currentSession.user.id).then((currentProfile) => {
          if (!mounted || revision !== authRevision.current) return;
          setProfile(currentProfile);
          setLoading(false);
        });
      }, 0);
    });

    return () => {
      mounted = false;
      authRevision.current += 1;
      subscription.unsubscribe();
    };
  }, [initializeAuth, loadProfile]);

  const signIn = useCallback(async (email: string, password: string) => {
    const { error } = await supabase.auth.signInWithPassword({ email, password });
    if (error) {
      console.error('MOVSAT AUTH: erro login:', error.message);
      return { error: friendlyAuthError(error) };
    }
    return { error: null };
  }, []);

  const updatePassword = useCallback(async (password: string) => {
    const { error } = await supabase.auth.updateUser({ password });
    if (error) {
      console.error('MOVSAT AUTH: erro ao atualizar senha:', error.message);
      return { error: friendlyAuthError(error) };
    }
    return { error: null };
  }, []);

  const finishPasswordRecovery = useCallback(() => {
    setPasswordRecovery(false);
  }, []);

  const signOut = useCallback(async () => {
    await supabase.auth.signOut();
    authRevision.current += 1;
    setProfile(null);
    setSession(null);
    setPasswordRecovery(false);
    setLoading(false);
  }, []);

  return (
    <AuthContext.Provider
      value={{
        session,
        profile,
        loading,
        passwordRecovery,
        signIn,
        updatePassword,
        finishPasswordRecovery,
        signOut,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
}

export function hasAccess(role: Role | null, allowed: Role[]): boolean {
  if (!role) return false;
  return allowed.includes(role);
}
