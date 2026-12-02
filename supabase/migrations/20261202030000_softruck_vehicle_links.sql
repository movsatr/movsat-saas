-- Vehicle year can be absent in the Softruck source; keep the vehicle instead of inventing a year.
ALTER TABLE public.veiculos ALTER COLUMN ano DROP NOT NULL;

-- Preserve every Softruck user/device association for a local vehicle.
-- The legacy veiculos.associado_id/rastreador_id columns remain as primary shortcuts.
CREATE TABLE IF NOT EXISTS public.softruck_vehicle_links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  vehicle_id uuid NOT NULL REFERENCES public.veiculos(id) ON DELETE CASCADE,
  association_type text NOT NULL CHECK (association_type IN ('user', 'device')),
  external_id text NOT NULL,
  associado_id uuid REFERENCES public.associados(id) ON DELETE SET NULL,
  rastreador_id uuid REFERENCES public.rastreadores(id) ON DELETE SET NULL,
  is_active boolean NOT NULL DEFAULT true,
  source_payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT softruck_vehicle_links_internal_target_check CHECK (
    (association_type = 'user' AND rastreador_id IS NULL)
    OR (association_type = 'device' AND associado_id IS NULL)
  ),
  CONSTRAINT softruck_vehicle_links_unique UNIQUE (vehicle_id, association_type, external_id)
);

CREATE INDEX IF NOT EXISTS idx_softruck_vehicle_links_vehicle
  ON public.softruck_vehicle_links(vehicle_id);
CREATE INDEX IF NOT EXISTS idx_softruck_vehicle_links_associado
  ON public.softruck_vehicle_links(associado_id) WHERE associado_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_softruck_vehicle_links_rastreador
  ON public.softruck_vehicle_links(rastreador_id) WHERE rastreador_id IS NOT NULL;

ALTER TABLE public.softruck_vehicle_links ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "softruck_vehicle_links_select" ON public.softruck_vehicle_links;
CREATE POLICY "softruck_vehicle_links_select"
  ON public.softruck_vehicle_links FOR SELECT TO authenticated
  USING (public.get_user_role() IN ('administrador', 'diretoria'));

DROP POLICY IF EXISTS "softruck_vehicle_links_write" ON public.softruck_vehicle_links;
CREATE POLICY "softruck_vehicle_links_write"
  ON public.softruck_vehicle_links FOR ALL TO authenticated
  USING (public.get_user_role() IN ('administrador', 'diretoria'))
  WITH CHECK (public.get_user_role() IN ('administrador', 'diretoria'));

GRANT SELECT, INSERT, UPDATE, DELETE ON public.softruck_vehicle_links TO authenticated;
