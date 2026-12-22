import { supabase } from '@/lib/supabase';
import type { AssociadoWithRelations } from '@/types';

const PAGE_SIZE = 50;

/** Busca todos os associados com seus veículos e rastreadores relacionados. */
export async function fetchAssociados(): Promise<AssociadoWithRelations[]> {
  const allAssociados: AssociadoWithRelations[] = [];
  let offset = 0;
  let hasMore = true;

  while (hasMore) {
    const { data: page, error } = await supabase
      .from('associados')
      .select(`
    *,
    rastreadores:rastreadores(
      id, imei, modelo, status, data_instalacao,
      veiculo:veiculos(id, placa, modelo, ano)
    ),
    veiculos:veiculos(
      id, placa, modelo, ano, id_externo, associado_id, rastreador_id, status,
      rastreador:rastreadores(id, imei, status)
    )
      `)
      .order('nome')
      .range(offset, offset + PAGE_SIZE - 1);

    if (error) throw error;
    if (!page || page.length === 0) { hasMore = false; break; }

    allAssociados.push(...(page as unknown as AssociadoWithRelations[]));

    if (page.length < PAGE_SIZE) { hasMore = false; }
    else { offset += PAGE_SIZE; }
  }
  return allAssociados;
}
