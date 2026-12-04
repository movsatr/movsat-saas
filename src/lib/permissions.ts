import type { Role } from '@/types';
import type { PageKey } from '@/contexts/NavContext';

/**
 * Matriz única de acesso às páginas. A autorização real continua sendo
 * aplicada pelo Supabase/RLS; esta matriz controla navegação e proteção visual.
 */
export const PAGE_ACCESS: Record<PageKey, Role[]> = {
  dashboard: ['operador', 'supervisor', 'diretoria', 'administrador'],
  associados: ['operador', 'supervisor', 'diretoria', 'administrador'],
  rastreadores: ['operador', 'supervisor', 'diretoria', 'administrador'],
  veiculos: ['operador', 'supervisor', 'diretoria', 'administrador'],
  ordens: ['operador', 'supervisor', 'diretoria', 'administrador'],
  prestadores: ['supervisor', 'diretoria', 'administrador'],
  estoque: ['operador', 'supervisor', 'diretoria', 'administrador'],
  financeiro: ['diretoria', 'administrador'],
  'base-tecnica': ['operador', 'supervisor', 'diretoria', 'administrador'],
  inteligencia: ['supervisor', 'diretoria', 'administrador'],
  // Supervisão pode consultar; somente diretoria/admin pode alterar regras e filas (RLS).
  automacao: ['supervisor', 'diretoria', 'administrador'],
  tarefas: ['operador', 'supervisor', 'diretoria', 'administrador'],
  administrador: ['administrador'],
};

export const AUTOMATION_MANAGE_ROLES: Role[] = ['diretoria', 'administrador'];

export function canAccessPage(role: Role | null | undefined, page: PageKey): boolean {
  return role !== null && role !== undefined && PAGE_ACCESS[page].includes(role);
}

export function canManageAutomation(role: Role | null | undefined): boolean {
  return role !== null && role !== undefined && AUTOMATION_MANAGE_ROLES.includes(role);
}
