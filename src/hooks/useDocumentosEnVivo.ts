'use client';

import { useEffect, useRef } from 'react';
import { realtimeClient } from '@/lib/realtime/client';

/**
 * Mantiene al día una pantalla con documentos: la vuelve a cargar cuando alguien (otra persona, otro sistema o un proceso)
 * sube, reemplaza, edita o elimina uno, y también al recuperar la conexión.
 */
export function useDocumentosEnVivo(recargar: () => void, caseId?: string) {
  const recargarRef = useRef(recargar);
  useEffect(() => { recargarRef.current = recargar; }, [recargar]);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const baja = realtimeClient.subscribe(['documentos'], (_evento, data) => {
      if (caseId && data.caseId && data.caseId !== caseId) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => recargarRef.current(), 250);
    });
    return () => {
      if (timer) clearTimeout(timer);
      baja();
    };
  }, [caseId]);
}
