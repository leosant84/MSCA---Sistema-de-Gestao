import React, { useState, useMemo, useEffect, useCallback } from 'react';
import {
  X,
  Building,
  CheckCircle2,
  Clock,
  MapPin,
  Calendar,
  Check,
  ShieldCheck,
  AlertTriangle,
  AlertCircle,
  ChevronLeft,
  ChevronRight,
  Send,
  MessageSquare,
  Edit3,
} from 'lucide-react';
import { supabase } from '../lib/supabase';
import { isEntryOverdue } from '../utils/competencia';
import { RawCnpjCopyButton } from './RawCnpjCopyButton';
import { useToast } from '../contexts/ToastContext';
import { useAuth } from '../contexts/AuthContext';
import { apuracaoValidationService, buildValidationKey } from '../services/apuracaoValidationService';
import { notificationService } from '../services/notificationService';
import {
  FISCAL_OBLIGATIONS,
  FOLHA_PAGAMENTO_OBLIGATIONS,
  hasClientFolha,
  isApuracaoConcluida,
  isApuracaoNA,
  normalizeApuracaoStatusInput,
  type FiscalRegimeType,
} from '../constants/fiscalObligations';
import type { Client, ClientApuracaoValidation } from '../types';

const isOperationalObligation = (obrigacao: string): boolean => {
  const norm = (obrigacao || '').trim().toUpperCase();
  return (
    norm.includes('BAIXAR') ||
    norm.includes('XML') ||
    norm.includes('IMPORTAR') ||
    norm.includes('DOMINIO') ||
    norm.includes('DOMÍNIO') ||
    norm.includes('EXTRATO') ||
    norm === 'ENVIO'
  );
};

const isSimplesAdmDeliverable = (obrigacao: string): boolean => {
  const norm = (obrigacao || '').trim().toUpperCase();

  // 1. PRO LAB / INSS (e variantes como GUIA INSS)
  if (
    norm === 'PRO LAB / INSS' ||
    norm === 'PRO-LAB / INSS' ||
    norm === 'PRO-LAB. / FOPAG' ||
    norm === 'PRO LAB/INSS' ||
    norm === 'GUIA INSS'
  ) {
    return true;
  }

  // 2. GERAR OS DAS (e variantes)
  if (
    norm === 'GERAR OS DAS' ||
    norm === 'GERAR O DAS' ||
    norm === 'DAS'
  ) {
    return true;
  }

  // 3. PARCELAMENTO (apenas quando houver para o cliente)
  if (
    norm === 'PARC. ATIVO' ||
    norm === 'PARCELAMENTO' ||
    norm === 'PARC.' ||
    norm === 'PARCELAM. ATIVO' ||
    norm === 'PARCELAMENTOS' ||
    norm.includes('PARC')
  ) {
    return true;
  }

  return false;
};

interface ClientApuracoesModalProps {
  isOpen: boolean;
  onClose: () => void;
  client: Client | null;
  regime: string;
  year: number;
  yearCompetencias: string[];
  obligations: string[];
  inputValues: Record<string, string>;
  validations: Record<string, ClientApuracaoValidation>;
  onStatusChange: (client: Client, obrigacao: string, competencia: string, newValue: string) => void;
  isObligationEnabled: (client: Client, obrigacao: string) => boolean;
  onOpenValidationModal?: (client: Client, competencia: string) => void;
  onRefreshData?: () => void;
  clients100Percent?: Client[];
  allClients?: Client[];
  onSelectClient?: (client: Client) => void;
  defaultCompetencia?: string;
  isAdmin?: boolean;
  onEditClient?: (client: Client) => void;
}

export const ClientApuracoesModal: React.FC<ClientApuracoesModalProps> = ({
  isOpen,
  onClose,
  client,
  regime,
  year,
  yearCompetencias,
  obligations,
  inputValues,
  validations,
  onStatusChange,
  isObligationEnabled,
  onRefreshData,
  clients100Percent = [],
  allClients = [],
  onSelectClient,
  defaultCompetencia,
  isAdmin: propIsAdmin,
  onEditClient,
}) => {
  const { toast } = useToast();
  const { profile, user, role, isAdmin: authIsAdmin } = useAuth();
  const roleNorm = (profile?.role || role || user?.user_metadata?.role || user?.app_metadata?.role || '').trim().toLowerCase();
  const isAdmin = Boolean(
    propIsAdmin ||
    authIsAdmin ||
    roleNorm === 'admin' ||
    roleNorm === 'validador' ||
    roleNorm === 'gestor' ||
    roleNorm === 'administrador' ||
    (user?.email || '').toLowerCase().includes('mssantos') ||
    (user?.email || '').toLowerCase().includes('leonardo')
  );
  const currentMonthIdx = (() => {
    const m = new Date().getMonth();
    return m === 0 ? 11 : m - 1;
  })();
  const [selectedComp, setSelectedComp] = useState<string>(
    () => defaultCompetencia || yearCompetencias[currentMonthIdx] || yearCompetencias[0] || 'set/26'
  );

  useEffect(() => {
    if (defaultCompetencia) {
      setSelectedComp(defaultCompetencia);
    }
  }, [defaultCompetencia, client?.id]);

  // Indicador de Inadimplência do Cliente (Exclusivo Perfil ADM)
  const [overdueAmount, setOverdueAmount] = useState<number | null>(null);

  useEffect(() => {
    if (!isAdmin || !client?.id) {
      setOverdueAmount(null);
      return;
    }

    let isMounted = true;
    const fetchClientOverdue = async () => {
      try {
        const { data, error } = await supabase
          .from('financial_entries')
          .select('id, valor, status, competencia, observacao')
          .eq('client_id', client.id)
          .in('status', ['À RECEBER', 'PROTESTADO']);

        if (error) throw error;
        if (isMounted) {
          if (!data || data.length === 0) {
            setOverdueAmount(0);
          } else {
            const overdueEntries = data.filter((e) => isEntryOverdue(e));
            const total = overdueEntries.reduce((acc, curr) => acc + Number(curr.valor || 0), 0);
            setOverdueAmount(total);
          }
        }
      } catch (err) {
        console.warn('Erro ao carregar inadimplência do cliente:', err);
        if (isMounted) setOverdueAmount(0);
      }
    };

    fetchClientOverdue();

    return () => {
      isMounted = false;
    };
  }, [client?.id, isAdmin]);

  // Estado para Modal de Confirmação de Pendência
  const [pendingModalOpen, setPendingModalOpen] = useState(false);
  const [pendingObligationTarget, setPendingObligationTarget] = useState<string | null>(null);
  const [pendingReason, setPendingReason] = useState('');
  const [pendingSubmitting, setPendingSubmitting] = useState(false);

  // Estado para Modal de Visualização de Detalhes da Pendência apontada pelo ADM
  const [viewNoteModal, setViewNoteModal] = useState<{
    isOpen: boolean;
    title: string;
    subtitle?: string;
    notes: string;
    adminName?: string;
    adminDate?: string;
  } | null>(null);

  // Buffer local para edições parciais no input sem gravar valores incompletos imediatamente no banco
  const [localInputBuffer, setLocalInputBuffer] = useState<Record<string, string>>({});

  // Lista de navegação ordenada alfabeticamente:
  // Prioriza clientes 100% apurados se houver mais de 1, caso contrário permite navegar entre os clientes disponíveis (allClients)
  const navigationClients = useMemo(() => {
    // Se a lista de 100% tem 2 ou mais clientes, usa ela
    let list = clients100Percent;
    
    // Se a lista de 100% tem menos de 2 clientes mas recebemos allClients, usa allClients
    if ((!list || list.length < 2) && allClients && allClients.length > 1) {
      list = allClients;
    }

    // Se o cliente atual não estiver na lista selecionada, inclui-o para que a posição e navegação funcionem sempre
    if (client && list && !list.some((c) => c.id === client.id)) {
      list = [client, ...list];
    }

    return [...(list || [])].sort((a, b) =>
      (a.razao_social || '').localeCompare(b.razao_social || '', 'pt-BR')
    );
  }, [clients100Percent, allClients, client]);

  const currentClientIdx = useMemo(() => {
    if (!client || navigationClients.length === 0) return -1;
    return navigationClients.findIndex((c) => c.id === client.id);
  }, [client, navigationClients]);

  const handlePrevClient = () => {
    if (navigationClients.length === 0 || !onSelectClient) return;
    const prevIdx = currentClientIdx <= 0 ? navigationClients.length - 1 : currentClientIdx - 1;
    onSelectClient(navigationClients[prevIdx]);
  };

  const handleNextClient = () => {
    if (navigationClients.length === 0 || !onSelectClient) return;
    const nextIdx = currentClientIdx >= navigationClients.length - 1 ? 0 : currentClientIdx + 1;
    onSelectClient(navigationClients[nextIdx]);
  };

  if (!isOpen || !client) return null;

  // Determina o regime fiscal efetivo do cliente ou da aba ativa
  const effectiveRegime = useMemo((): FiscalRegimeType => {
    if (regime === 'Folha de Pagamento') return 'Folha de Pagamento';
    const cReg = (client.regime_tributario || '').trim().toUpperCase();
    if (cReg.includes('PRESUMIDO') || regime === 'Lucro Presumido') return 'Lucro Presumido';
    return 'Simples Nacional';
  }, [client.regime_tributario, regime]);

  // Obrigações a exibir e validar no modal:
  // Inclui todas as obrigações potenciais do regime e folha ativas
  const baseObligations = useMemo(() => {
    let allPotential: string[] = [];

    if (effectiveRegime === 'Simples Nacional') {
      const simplesBase = obligations.length > 0 ? obligations : FISCAL_OBLIGATIONS['Simples Nacional'];
      allPotential = [...simplesBase];
      if (hasClientFolha(client)) {
        allPotential = [...allPotential, ...FOLHA_PAGAMENTO_OBLIGATIONS];
      }
    } else if (effectiveRegime === 'Lucro Presumido') {
      const presumidoBase = obligations.length > 0 ? obligations : FISCAL_OBLIGATIONS['Lucro Presumido'];
      allPotential = [...presumidoBase, 'PRO LAB / INSS'];
      if (hasClientFolha(client)) {
        allPotential = [...allPotential, ...FOLHA_PAGAMENTO_OBLIGATIONS];
      }
    } else {
      allPotential = obligations.length > 0 ? obligations : FOLHA_PAGAMENTO_OBLIGATIONS;
    }

    return Array.from(new Set(allPotential));
  }, [effectiveRegime, obligations, client]);

  // Obrigações ativas no perfil do cliente (cadastradas / habilitadas)
  const clientObligations = useMemo(() => {
    return baseObligations.filter((ob) => isObligationEnabled(client, ob));
  }, [baseObligations, client, isObligationEnabled]);

  // Auxiliar: checa se a obrigação faz parte do escopo de homologação do perfil ADM
  const isObligationForAdm = useCallback(
    (obrigacao: string) => {
      if (effectiveRegime === 'Lucro Presumido') {
        return true;
      }
      if (effectiveRegime === 'Simples Nacional') {
        if (isSimplesAdmDeliverable(obrigacao)) return true;
        if (hasClientFolha(client) && FOLHA_PAGAMENTO_OBLIGATIONS.includes(obrigacao) && !isOperationalObligation(obrigacao)) {
          return true;
        }
        return false;
      }
      return !isOperationalObligation(obrigacao);
    },
    [effectiveRegime, client]
  );

  // Filtro de Visualização no Modal:
  // 'ALL' (padrão): exibe todas as apurações habilitadas do cliente (garantindo que se o total for 2/4 ou 6/8, todas apareçam)
  // 'ADM_ONLY': exibe apenas as obrigações que exigem homologação do Administrador
  const [viewScopeFilter, setViewScopeFilter] = useState<'ALL' | 'ADM_ONLY'>('ALL');

  const displayedObligations = useMemo(() => {
    if (viewScopeFilter === 'ADM_ONLY') {
      return clientObligations.filter((ob) => isObligationForAdm(ob));
    }
    return clientObligations;
  }, [clientObligations, viewScopeFilter, isObligationForAdm]);

  // Subtotais de Regime e Folha para clientes com Folha consolidada
  const regimeObligations = useMemo(() => {
    return displayedObligations.filter((ob) => !FOLHA_PAGAMENTO_OBLIGATIONS.includes(ob));
  }, [displayedObligations]);

  const folhaObligations = useMemo(() => {
    return displayedObligations.filter((ob) => FOLHA_PAGAMENTO_OBLIGATIONS.includes(ob));
  }, [displayedObligations]);

  const okRegimeCountInMonth = useMemo(() => {
    if (!client) return 0;
    return regimeObligations.filter((ob) => {
      const key = `${client.id}::${ob}::${selectedComp}`;
      const val = inputValues[key];
      return isApuracaoConcluida(val);
    }).length;
  }, [client, regimeObligations, selectedComp, inputValues]);

  const okFolhaCountInMonth = useMemo(() => {
    if (!client) return 0;
    return folhaObligations.filter((ob) => {
      const key = `${client.id}::${ob}::${selectedComp}`;
      const val = inputValues[key];
      return isApuracaoConcluida(val);
    }).length;
  }, [client, folhaObligations, selectedComp, inputValues]);

  // Estatísticas no mês selecionado
  const totalInMonth = displayedObligations.length;
  const okCountInMonth = displayedObligations.filter((ob) => {
    const key = `${client.id}::${ob}::${selectedComp}`;
    const val = inputValues[key];
    return isApuracaoConcluida(val);
  }).length;
  const percentInMonth = totalInMonth > 0 ? Math.round((okCountInMonth / totalInMonth) * 100) : 0;
  const isMonth100 = totalInMonth > 0 && okCountInMonth === totalInMonth;

  // Status de validação do ADM para o cliente no mês selecionado
  const currentValidationKey = buildValidationKey(client.id, selectedComp);
  const currentValidation = validations[currentValidationKey];
  const isNeedsReview = currentValidation?.status === 'NEEDS_REVIEW';
  const isEnviadoCliente = Boolean(currentValidation?.enviado_cliente === true);

  // Verifica se uma obrigação específica está validada pelo ADM
  // Estritamente vinculada à existência da apuração ativa: se a apuração foi desfeita, não é validada
  const isObligationValidated = (obrigacao: string) => {
    const key = `${client.id}::${obrigacao}::${selectedComp}`;
    const val = inputValues[key];
    const isOk = isApuracaoConcluida(val);
    if (!isOk) return false;

    if (!currentValidation) return false;
    if (currentValidation.validated_obligations && Array.isArray(currentValidation.validated_obligations)) {
      if (currentValidation.validated_obligations.includes(obrigacao)) return true;
      const obNorm = (obrigacao || '').trim().toUpperCase();
      if (obNorm === 'PRO LAB / INSS') {
        return (
          currentValidation.validated_obligations.includes('GUIA INSS') ||
          currentValidation.validated_obligations.includes('PRO-LAB. / FOPAG')
        );
      }
      if (obNorm === 'PARC. ATIVO' || obNorm === 'PARCELAMENTO' || obNorm === 'PARC.') {
        return (
          currentValidation.validated_obligations.includes('PARCELAMENTO') ||
          currentValidation.validated_obligations.includes('PARC.') ||
          currentValidation.validated_obligations.includes('PARCELAM. ATIVO') ||
          currentValidation.validated_obligations.includes('PARC. ATIVO')
        );
      }
      if (obNorm === 'GERAR OS DAS' || obNorm === 'GERAR O DAS') {
        return (
          currentValidation.validated_obligations.includes('GERAR OS DAS') ||
          currentValidation.validated_obligations.includes('GERAR O DAS')
        );
      }
      return false;
    }
    return currentValidation.status === 'APPROVED';
  };

  // Verifica se uma obrigação específica tem apontamento de pendência pelo ADM
  const checkObligationNeedsReview = (obrigacao: string) => {
    if (isObligationValidated(obrigacao)) return false;
    if (!currentValidation || currentValidation.status !== 'NEEDS_REVIEW') return false;
    if (currentValidation.pending_obligations && currentValidation.pending_obligations.length > 0) {
      if (currentValidation.pending_obligations.includes(obrigacao)) return true;
      const obNorm = (obrigacao || '').trim().toUpperCase();
      if (obNorm === 'PRO LAB / INSS') {
        return (
          currentValidation.pending_obligations.includes('GUIA INSS') ||
          currentValidation.pending_obligations.includes('PRO-LAB. / FOPAG')
        );
      }
      if (obNorm === 'PARC. ATIVO' || obNorm === 'PARCELAMENTO' || obNorm === 'PARC.') {
        return (
          currentValidation.pending_obligations.includes('PARCELAMENTO') ||
          currentValidation.pending_obligations.includes('PARC.') ||
          currentValidation.pending_obligations.includes('PARCELAM. ATIVO') ||
          currentValidation.pending_obligations.includes('PARC. ATIVO')
        );
      }
      if (obNorm === 'GERAR OS DAS' || obNorm === 'GERAR O DAS') {
        return (
          currentValidation.pending_obligations.includes('GERAR OS DAS') ||
          currentValidation.pending_obligations.includes('GERAR O DAS')
        );
      }
      return false;
    }
    return true;
  };

  // Obrigações que dependem da validação do ADM
  const admObligations = useMemo(() => {
    return clientObligations.filter((ob) => isObligationForAdm(ob));
  }, [clientObligations, isObligationForAdm]);

  // Contagem de obrigações validadas pelo ADM
  const validatedObligationsCount = admObligations.filter((ob) => isObligationValidated(ob)).length;
  const isAllAdmObligationsValidated =
    admObligations.length > 0 && validatedObligationsCount === admObligations.length;
  const isPartiallyValidated =
    validatedObligationsCount > 0 && validatedObligationsCount < admObligations.length;

  // Checa se há qualquer apuração pendente de validação pelo ADM (itens em "Aguardando ADM")
  const hasItemsAguardandoAdm = clientObligations.some((ob) => {
    const key = `${client.id}::${ob}::${selectedComp}`;
    const val = inputValues[key];
    const isOk = isApuracaoConcluida(val);
    return isOk && isObligationForAdm(ob) && !isObligationValidated(ob);
  });

  // Todas as apurações do cliente na competência estão apuradas (OK ou N/A)?
  const allClientTotal = clientObligations.length;
  const allClientOkCount = clientObligations.filter((ob) => {
    const key = `${client.id}::${ob}::${selectedComp}`;
    const val = inputValues[key];
    return isApuracaoConcluida(val);
  }).length;
  const isAllClientObligationsOk = allClientTotal > 0 && allClientOkCount === allClientTotal;

  // Condição estrita: Uma competência ou resumo de cliente não pode ficar em estado cinza nem exibir
  // 100% Validado & Enviado / 100% Homologado e Enviado ao Cliente enquanto existirem apurações
  // pendentes de validação pelo ADM (como itens em Aguardando ADM) ou etapas não concluídas.
  const isCompetencia100Validada =
    isAllClientObligationsOk &&
    isAllAdmObligationsValidated &&
    !hasItemsAguardandoAdm &&
    !isNeedsReview &&
    (currentValidation?.pending_obligations?.length ?? 0) === 0;

  // Condição estrita para "Validado & Enviado" / "100% Homologado e Enviado ao Cliente":
  // O estado cinza / homologado só deve ser assumido quando TODAS as apurações exigidas daquela competência
  // estiverem validadas pelo ADM (Aprovado / Validado ADM) e enviadas ao cliente (Enviado ao Cliente).
  const isValidadoEEnviadoCompetencia = isCompetencia100Validada && isEnviadoCliente;

  // Modo cinza da tabela e botões do modal:
  // Só assume tons de cinza quando estiver REALMENTE validada e enviada!
  // Enquanto houver pendência de validação pelo ADM (como itens em Aguardando ADM) ou não enviada,
  // permanece totalmente colorida!
  const isModalGrayMode = isValidadoEEnviadoCompetencia;

  // Estatísticas no ano inteiro (todas as competências x obrigações)
  let totalInYear = 0;
  let okCountInYear = 0;
  yearCompetencias.forEach((comp) => {
    displayedObligations.forEach((ob) => {
      totalInYear++;
      const key = `${client.id}::${ob}::${comp}`;
      const val = inputValues[key];
      if (isApuracaoConcluida(val)) {
        okCountInYear++;
      }
    });
  });
  const percentInYear = totalInYear > 0 ? Math.round((okCountInYear / totalInYear) * 100) : 0;

  const handleInputChange = (obrigacao: string, rawValue: string) => {
    const trimmed = rawValue.trim().toUpperCase();
    const key = `${client.id}::${obrigacao}::${selectedComp}`;
    if (trimmed === 'OK' || trimmed === 'N/A') {
      setLocalInputBuffer((prev) => {
        const next = { ...prev };
        delete next[key];
        return next;
      });
      onStatusChange(client, obrigacao, selectedComp, trimmed);
    } else {
      // Atualiza localmente no buffer sem disparar salvamento precoce como OBS
      setLocalInputBuffer((prev) => ({ ...prev, [key]: rawValue }));
    }
  };

  const handleInputBlurOrSubmit = (obrigacao: string, rawValue: string) => {
    const key = `${client.id}::${obrigacao}::${selectedComp}`;
    setLocalInputBuffer((prev) => {
      const next = { ...prev };
      delete next[key];
      return next;
    });
    const finalVal = normalizeApuracaoStatusInput(rawValue);
    onStatusChange(client, obrigacao, selectedComp, finalVal);
  };

  const handleToggleStatus = (obrigacao: string) => {
    const key = `${client.id}::${obrigacao}::${selectedComp}`;
    const val = inputValues[key];
    const isExactOk = (val || '').trim().toUpperCase() === 'OK';
    const nextVal = isExactOk ? '' : 'OK';

    onStatusChange(client, obrigacao, selectedComp, nextVal);
    if (nextVal === 'OK') {
      toast(`${obrigacao}: Marcado como OK`, 'success');
    } else {
      toast(`${obrigacao}: Marcado como Pendente`, 'info');
    }
  };

  const handleToggleNA = (obrigacao: string) => {
    const key = `${client.id}::${obrigacao}::${selectedComp}`;
    const val = inputValues[key];
    const isNA = isApuracaoNA(val);
    const nextVal = isNA ? '' : 'N/A';

    onStatusChange(client, obrigacao, selectedComp, nextVal);
    if (nextVal === 'N/A') {
      toast(`${obrigacao}: Marcado como N/A`, 'success');
    } else {
      toast(`${obrigacao}: Marcado como Pendente`, 'info');
    }
  };

  const handleMarkAllVisibleOk = async () => {
    for (const ob of displayedObligations) {
      const key = `${client.id}::${ob}::${selectedComp}`;
      const val = inputValues[key];
      if (!isApuracaoConcluida(val)) {
        await onStatusChange(client, ob, selectedComp, 'OK');
      }
    }
    toast(`Todas as ${displayedObligations.length} apurações de ${selectedComp.toUpperCase()} concluídas!`, 'success');
    onRefreshData?.();
  };

  const handleUnmarkAll = async () => {
    for (const ob of displayedObligations) {
      const key = `${client.id}::${ob}::${selectedComp}`;
      const val = inputValues[key];
      if ((val || '').trim() !== '') {
        await onStatusChange(client, ob, selectedComp, '');
      }
    }
    toast(`Apurações de ${selectedComp.toUpperCase()} desmarcadas (pendentes)!`, 'info');
    onRefreshData?.();
  };

  // Alterna o status de Enviado ao Cliente para o mês
  const handleToggleEnviadoCliente = async () => {
    if (!isAdmin) {
      toast('Apenas gestores administradores podem alterar o status de envio ao cliente.', 'info');
      return;
    }
    if (!isCompetencia100Validada && !isEnviadoCliente) {
      toast('Para marcar como enviado, a competência deve estar 100% apurada e com todas as etapas validadas pelo ADM.', 'info');
      return;
    }
    const nextEnviado = !isEnviadoCliente;
    try {
      await apuracaoValidationService.setEnviadoCliente({
        clientId: client.id,
        competencia: selectedComp,
        regime,
        enviado: nextEnviado,
        adminId: user?.id,
        adminName: profile?.full_name || 'Gestor ADM',
      });
      if (nextEnviado) {
        toast(`Apuração de ${selectedComp.toUpperCase()} validada e enviada ao cliente!`, 'success');
      } else {
        toast(`Marcação de envio ao cliente removida para ${selectedComp.toUpperCase()}.`, 'info');
      }
      onRefreshData?.();
    } catch {
      toast('Erro ao atualizar status de envio ao cliente.', 'error');
    }
  };

  // Botão Aprovado (homologa individualmente a obrigação)
  const handleApproveObligation = async (obrigacao: string) => {
    if (!isAdmin) {
      toast('Apenas gestores administradores podem validar apurações.', 'info');
      return;
    }

    const key = `${client.id}::${obrigacao}::${selectedComp}`;
    const val = inputValues[key];
    if (!isApuracaoConcluida(val)) {
      await onStatusChange(client, obrigacao, selectedComp, 'OK');
    }

    await apuracaoValidationService.toggleObligationValidation({
      clientId: client.id,
      competencia: selectedComp,
      regime,
      obrigacao,
      allClientObligations: admObligations,
      validated: true,
      adminId: user?.id,
      adminName: profile?.full_name || 'Gestor ADM',
    });

    toast(`Obrigação "${obrigacao}" aprovada pelo ADM!`, 'success');
    onRefreshData?.();
  };

  // Botão Pendente (abre modal de confirmação e desabilita status OK)
  const handleOpenPendingModal = (obrigacao: string) => {
    if (!isAdmin) {
      toast('Apenas gestores administradores podem apontar pendências.', 'info');
      return;
    }
    setPendingObligationTarget(obrigacao);
    setPendingReason('');
    setPendingModalOpen(true);
  };

  // Confirmar pendência: desabilita o status OK, registra pendência e notifica analista
  const handleConfirmPending = async () => {
    if (!pendingObligationTarget) return;
    setPendingSubmitting(true);
    try {
      // 1. Desabilita o status OK da apuração
      onStatusChange(client, pendingObligationTarget, selectedComp, '');

      // 2. Desvalida a obrigação caso estivesse aprovada
      await apuracaoValidationService.toggleObligationValidation({
        clientId: client.id,
        competencia: selectedComp,
        regime,
        obrigacao: pendingObligationTarget,
        allClientObligations: admObligations,
        validated: false,
        adminId: user?.id,
        adminName: profile?.full_name || 'Gestor ADM',
      });

      // 3. Marca como NEEDS_REVIEW no registro de validação
      await apuracaoValidationService.setValidationNeedsReview({
        clientId: client.id,
        competencia: selectedComp,
        regime,
        adminId: user?.id,
        adminName: profile?.full_name || 'Gestor ADM',
        reviewNotes: pendingReason.trim() || `Pendência apontada na obrigação: ${pendingObligationTarget}`,
        pendingObligations: [pendingObligationTarget],
      });

      // 4. Dispara notificação automática detalhada para o analista
      await notificationService.notifyOperatorReviewNeeded({
        client_id: client.id,
        client_name: client.razao_social,
        competencia: selectedComp,
        regime,
        admin_id: user?.id,
        admin_name: profile?.full_name || 'Gestor ADM',
        review_notes: pendingReason.trim() || `Pendência apontada na obrigação: ${pendingObligationTarget}`,
        pending_obligations: [pendingObligationTarget],
      });

      toast(`Pendência apontada em "${pendingObligationTarget}" e notificação enviada ao analista!`, 'info');
      setPendingModalOpen(false);
      setPendingObligationTarget(null);
      setPendingReason('');
      onRefreshData?.();
    } catch {
      toast('Erro ao apontar pendência.', 'error');
    } finally {
      setPendingSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 overflow-y-auto bg-stone-900/60 backdrop-blur-xs flex items-center justify-center p-2 sm:p-4">
      <div className="bg-white rounded-2xl shadow-2xl border border-stone-200/80 w-full max-w-4xl overflow-hidden flex flex-col max-h-[92vh] animate-in fade-in zoom-in-95">
        {/* Cabeçalho */}
        <div className="p-4 px-6 border-b border-stone-100 bg-gradient-to-r from-stone-50 via-white to-amber-50/40 flex items-start justify-between gap-4">
          <div className="flex-1 min-w-0 pr-2">
            <div className="flex items-center space-x-2 text-[10px] font-bold text-[#A67C2E] uppercase tracking-wider">
              <span>{regime}</span>
              <span>•</span>
              <span className="font-mono bg-stone-100 text-stone-700 px-1.5 py-0.2 rounded">
                DOM.: {client.numero_pasta || '-'}
              </span>
              <span>•</span>
              <span className="font-mono bg-amber-100 text-amber-900 px-1.5 py-0.2 rounded font-bold">
                ANO: {year}
              </span>
            </div>

            <div className="mt-1">
              <h2 className="text-base sm:text-lg font-bold text-stone-900 flex items-center space-x-2">
                <Building className="w-4 h-4 text-[#C5A059] shrink-0" />
                <button
                  type="button"
                  onClick={() => onEditClient?.(client)}
                  className="truncate text-left hover:text-[#C5A059] hover:underline cursor-pointer flex items-center space-x-1.5 group"
                  title={`Clique para editar os dados cadastrais e obrigações de ${client.razao_social}`}
                >
                  <span className="truncate">{client.razao_social}</span>
                  <Edit3 className="w-3.5 h-3.5 text-stone-400 group-hover:text-[#C5A059] shrink-0 transition-colors" />
                </button>
              </h2>
            </div>

            <div className="flex flex-wrap items-center gap-2 mt-1">
              <RawCnpjCopyButton cnpj={client.cnpj} />

              {client.localidade && (
                <div className="inline-flex items-center space-x-1 text-[10px] text-stone-600 bg-stone-50 px-2 py-0.2 rounded-md border border-stone-200">
                  <MapPin className="w-2.5 h-2.5 text-[#C5A059]" />
                  <span className="uppercase">{client.localidade}</span>
                </div>
              )}

              <span
                className={`text-[10px] px-2 py-0.2 rounded-full font-bold shadow-2xs ${
                  percentInYear === 100
                    ? 'bg-emerald-100 text-emerald-800 border border-emerald-300'
                    : 'bg-amber-100 text-amber-900 border border-amber-300'
                }`}
              >
                Ano {year}: {percentInYear}% concluído ({okCountInYear}/{totalInYear})
              </span>

              {/* Indicador de Inadimplência do Cliente (Exclusivo Perfil ADM) */}
              {isAdmin && overdueAmount !== null && (
                overdueAmount > 0 ? (
                  <div
                    title={`Cliente com pendência financeira de ${new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(overdueAmount)} em aberto`}
                    className="inline-flex items-center space-x-1 text-[10px] font-bold text-rose-700 bg-rose-50 px-2 py-0.2 rounded-full border border-rose-200 shadow-2xs"
                  >
                    <AlertCircle className="w-2.5 h-2.5 text-rose-600 shrink-0" />
                    <span>Inadimplente: {new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(overdueAmount)}</span>
                  </div>
                ) : (
                  <div
                    title="Cliente sem pendências financeiras em aberto"
                    className="inline-flex items-center space-x-1 text-[10px] font-bold text-emerald-700 bg-emerald-50 px-2 py-0.2 rounded-full border border-emerald-200 shadow-2xs"
                  >
                    <CheckCircle2 className="w-2.5 h-2.5 text-emerald-600 shrink-0" />
                    <span>Em dia</span>
                  </div>
                )
              )}

              {(regime === 'Lucro Presumido' || regime === 'Simples Nacional') && hasClientFolha(client) && folhaObligations.length > 0 && (
                <div className="inline-flex items-center space-x-1 text-[10px] text-stone-500 bg-stone-50 border border-stone-200/80 px-2 py-0.2 rounded-md">
                  <span className="text-stone-400">Composição ({selectedComp}):</span>
                  <span className="font-semibold text-stone-700">Regime: {okRegimeCountInMonth}/{regimeObligations.length}</span>
                  <span>•</span>
                  <span className="font-semibold text-amber-800">Folha: {okFolhaCountInMonth}/{folhaObligations.length}</span>
                </div>
              )}
            </div>
          </div>

          {/* Área Fixa à Direita: Navegador Estático de Clientes + Botão Fechar */}
          <div className="flex items-center space-x-3 shrink-0 pt-0.5">
            {navigationClients.length > 1 && currentClientIdx !== -1 && (
              <div className="flex items-center space-x-1 bg-white shadow-2xs rounded-xl p-1 border border-stone-200/80">
                <button
                  type="button"
                  onClick={handlePrevClient}
                  className="p-1 rounded-lg hover:bg-stone-100 text-stone-600 hover:text-stone-900 transition-colors cursor-pointer"
                  title="Cliente anterior"
                >
                  <ChevronLeft className="w-4 h-4" />
                </button>
                <span className="text-[11px] font-mono px-1.5 font-bold text-stone-700 min-w-[56px] text-center select-none">
                  {currentClientIdx + 1}/{navigationClients.length}
                </span>
                <button
                  type="button"
                  onClick={handleNextClient}
                  className="p-1 rounded-lg hover:bg-stone-100 text-stone-600 hover:text-stone-900 transition-colors cursor-pointer"
                  title="Próximo cliente"
                >
                  <ChevronRight className="w-4 h-4" />
                </button>
              </div>
            )}

            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-lg text-stone-400 hover:text-stone-700 hover:bg-stone-100 transition-colors cursor-pointer shrink-0"
              title="Fechar formulário"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* 1. SELETOR DE COMPETÊNCIA: SELECT/FILTRO AO INVÉS DE ABAS HORIZONTAIS */}
        <div className="p-2.5 px-6 bg-stone-50 border-b border-stone-200/60 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center space-x-3">
            <div className="flex items-center space-x-2 bg-white border border-stone-300/80 rounded-xl px-3 py-1 shadow-2xs">
              <Calendar className="w-3.5 h-3.5 text-[#C5A059] shrink-0" />
              <label htmlFor="comp-select" className="text-xs font-bold text-stone-600 uppercase tracking-wider shrink-0">
                Competência:
              </label>
              <select
                id="comp-select"
                value={selectedComp}
                onChange={(e) => setSelectedComp(e.target.value)}
                className="bg-transparent text-xs font-bold text-stone-900 focus:outline-none cursor-pointer pr-2"
              >
                {yearCompetencias.map((comp) => {
                  const mLabel = comp.split('/')[0].toUpperCase();
                  const compValKey = buildValidationKey(client.id, comp);
                  const valRecord = validations[compValKey];
                  const isCompEnviado = Boolean(valRecord?.enviado_cliente === true);

                  const allClientOkInComp = clientObligations.every((ob) => {
                    const key = `${client.id}::${ob}::${comp}`;
                    const val = inputValues[key];
                    return isApuracaoConcluida(val);
                  });

                  // Checa se todas as obrigações do ADM estão validadas nessa competência
                  const allAdmValidInComp =
                    admObligations.length > 0 &&
                    admObligations.every((ob) => {
                      const key = `${client.id}::${ob}::${comp}`;
                      const isOk = isApuracaoConcluida(inputValues[key]);
                      if (!isOk || !valRecord) return false;
                      if (valRecord.validated_obligations && Array.isArray(valRecord.validated_obligations)) {
                        return valRecord.validated_obligations.includes(ob);
                      }
                      return valRecord.status === 'APPROVED';
                    });

                  const hasCompReview = valRecord?.status === 'NEEDS_REVIEW' || (valRecord?.pending_obligations?.length ?? 0) > 0;
                  const isCompFullyValidated = allClientOkInComp && allAdmValidInComp && !hasCompReview;

                  let suffix = '';
                  if (isCompFullyValidated && isCompEnviado) {
                    suffix = ' ✓ (Validado & Enviado)';
                  } else if (isCompFullyValidated) {
                    suffix = ' ✉ (Validado - Pendente Envio)';
                  } else if (allClientOkInComp) {
                    suffix = ' (100% Apurado)';
                  }

                  return (
                    <option key={comp} value={comp}>
                      {mLabel}/{comp.split('/')[1] || year} {suffix}
                    </option>
                  );
                })}
              </select>
            </div>

            {/* Badge de Status Geral do Mês Selecionado */}
            <div className="hidden sm:flex items-center space-x-1.5">
              <span
                className={`text-[10px] font-bold px-2 py-0.5 rounded-full inline-flex items-center space-x-1 border ${
                  isValidadoEEnviadoCompetencia
                    ? 'bg-emerald-100 text-emerald-800 border-emerald-300'
                    : isCompetencia100Validada
                    ? 'bg-blue-50 text-blue-800 border-blue-300'
                    : isNeedsReview
                    ? 'bg-rose-100 text-rose-800 border-rose-300'
                    : isPartiallyValidated
                    ? 'bg-blue-100 text-blue-800 border-blue-300'
                    : hasItemsAguardandoAdm
                    ? 'bg-slate-100 text-slate-700 border-slate-300'
                    : isMonth100
                    ? 'bg-slate-100 text-slate-700 border-slate-300'
                    : 'bg-amber-100 text-amber-900 border-amber-300'
                }`}
              >
                {isValidadoEEnviadoCompetencia ? (
                  <>
                    <CheckCircle2 className="w-3 h-3 text-emerald-600" />
                    <span>100% Validado & Enviado</span>
                  </>
                ) : isCompetencia100Validada ? (
                  <>
                    <Send className="w-3 h-3 text-blue-600" />
                    <span>Validado ADM (Pendente Envio)</span>
                  </>
                ) : isNeedsReview ? (
                  <>
                    <AlertTriangle className="w-3 h-3 text-rose-600" />
                    <span>Revisão Apontada</span>
                  </>
                ) : isPartiallyValidated ? (
                  <>
                    <ShieldCheck className="w-3 h-3 text-blue-600" />
                    <span>Validação Parcial ({validatedObligationsCount}/{admObligations.length})</span>
                  </>
                ) : hasItemsAguardandoAdm ? (
                  <>
                    <Clock className="w-3 h-3 text-slate-500" />
                    <span>Aguardando Validação ADM</span>
                  </>
                ) : isMonth100 ? (
                  <>
                    <Clock className="w-3 h-3 text-slate-500" />
                    <span>100% (Aguardando Validação)</span>
                  </>
                ) : (
                  <>
                    <Clock className="w-3 h-3 text-amber-600" />
                    <span>{percentInMonth}% em andamento</span>
                  </>
                )}
              </span>
            </div>
          </div>

          {/* Botões de Ação em Lote e Ação de Envio ao Cliente */}
          <div className="flex items-center flex-wrap gap-2 shrink-0">
            {isAdmin && (
              <div className="inline-flex items-center bg-stone-100 p-0.5 rounded-xl border border-stone-200/80 text-xs">
                <button
                  type="button"
                  onClick={() => setViewScopeFilter('ALL')}
                  className={`px-2 py-1 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                    viewScopeFilter === 'ALL'
                      ? 'bg-white text-stone-900 shadow-2xs'
                      : 'text-stone-500 hover:text-stone-800'
                  }`}
                  title="Exibir todas as apurações habilitadas para este cliente"
                >
                  Todas ({clientObligations.length})
                </button>
                <button
                  type="button"
                  onClick={() => setViewScopeFilter('ADM_ONLY')}
                  className={`px-2 py-1 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                    viewScopeFilter === 'ADM_ONLY'
                      ? 'bg-white text-stone-900 shadow-2xs'
                      : 'text-stone-500 hover:text-stone-800'
                  }`}
                  title="Filtrar apenas as obrigações que exigem homologação do Administrador"
                >
                  Entregas ADM ({admObligations.length})
                </button>
              </div>
            )}

            {isAdmin && (
              <button
                type="button"
                onClick={handleToggleEnviadoCliente}
                className={`inline-flex items-center space-x-1 px-2.5 py-1 rounded-lg text-xs font-semibold transition-all cursor-pointer shadow-2xs border ${
                  isValidadoEEnviadoCompetencia
                    ? 'bg-emerald-600 hover:bg-emerald-700 text-white border-emerald-700 shadow-emerald-200'
                    : 'bg-blue-50 hover:bg-blue-100 text-blue-700 border-blue-300'
                }`}
                title={
                  isValidadoEEnviadoCompetencia
                    ? 'Clique para desmarcar envio ao cliente'
                    : isCompetencia100Validada
                    ? 'Marcar apuração como enviada ao cliente'
                    : 'A apuração ainda possui pendências de preenchimento ou validação'
                }
              >
                <Send className="w-3.5 h-3.5" />
                <span>{isValidadoEEnviadoCompetencia ? 'Enviado ao Cliente ✓' : 'Marcar como Enviado'}</span>
              </button>
            )}

            <button
              type="button"
              onClick={handleMarkAllVisibleOk}
              className="inline-flex items-center space-x-1 px-2.5 py-1 rounded-lg bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-200 text-xs font-semibold transition-all cursor-pointer shadow-2xs"
              title={`Marcar todas as apurações de ${selectedComp.toUpperCase()} como OK`}
            >
              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
              <span>Marcar todas como OK</span>
            </button>

            <button
              type="button"
              onClick={handleUnmarkAll}
              className="inline-flex items-center space-x-1 px-2.5 py-1 rounded-lg bg-stone-100 hover:bg-stone-200 text-stone-700 border border-stone-200 text-xs font-semibold transition-all cursor-pointer shadow-2xs"
              title={`Limpar todas as apurações de ${selectedComp.toUpperCase()} (tornar pendente)`}
            >
              <X className="w-3.5 h-3.5 text-stone-500" />
              <span>Desmarcar todas</span>
            </button>
          </div>
        </div>

        {/* Banner de Apontamento de Pendência do ADM com Motivo */}
        {isNeedsReview && (
          <div className="bg-rose-50 border-b border-rose-200 px-6 py-2.5 flex items-start justify-between gap-4 text-xs text-rose-900">
            <div className="flex items-start space-x-2.5">
              <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
              <div>
                <p className="font-bold text-rose-800">
                  Apontamento de Pendência pelo Administrador ({selectedComp.toUpperCase()}):
                </p>
                <p className="mt-0.5 text-stone-700 italic">
                  &ldquo;{currentValidation?.review_notes || 'Favor revisar as etapas pendentes desta apuração.'}&rdquo;
                </p>
                {currentValidation?.reviewed_by_name && (
                  <p className="text-[10px] text-stone-500 mt-0.5">
                    Registrado por <strong>{currentValidation.reviewed_by_name}</strong>
                    {currentValidation.reviewed_at && ` em ${new Date(currentValidation.reviewed_at).toLocaleDateString('pt-BR')}`}
                  </p>
                )}
              </div>
            </div>
            {currentValidation?.review_notes && (
              <button
                type="button"
                onClick={() => {
                  setViewNoteModal({
                    isOpen: true,
                    title: 'Apontamento de Pendência do Administrador',
                    subtitle: `${client.razao_social} • Competência: ${selectedComp.toUpperCase()}`,
                    notes: currentValidation.review_notes || '',
                    adminName: currentValidation.reviewed_by_name || 'Gestor ADM',
                    adminDate: currentValidation.reviewed_at || undefined,
                  });
                }}
                className="inline-flex items-center space-x-1 px-2.5 py-1 rounded-lg bg-white hover:bg-rose-100 text-rose-800 border border-rose-300 font-semibold text-xs transition-colors cursor-pointer shrink-0 shadow-2xs"
              >
                <MessageSquare className="w-3.5 h-3.5 text-rose-600" />
                <span>Ver Motivo Completo</span>
              </button>
            )}
          </div>
        )}

        {/* 2. TABELA DE OBRIGAÇÕES COM STATUS DA VALIDAÇÃO E CHECKBOX ADM */}
        <div
          className={`flex-1 overflow-y-auto min-h-[260px] transition-all duration-200 ${
            isModalGrayMode ? 'grayscale opacity-90' : ''
          }`}
          style={isModalGrayMode ? { filter: 'grayscale(100%)', opacity: 0.92 } : undefined}
        >
          <table className="w-full text-left border-collapse">
            <thead className="sticky top-0 z-10 bg-stone-100 shadow-xs">
              <tr className="border-b border-stone-200 text-[10px] font-bold text-stone-600 uppercase tracking-wider select-none">
                <th className="py-2 px-4 w-12 text-center">Item</th>
                <th className="py-2 px-4">Obrigação / Apuração</th>
                <th className="py-2 px-4 text-center">Competência</th>
                <th className="py-2 px-4 text-center">Status da Apuração</th>
                <th className="py-2 px-4 text-right">
                  <div className="inline-flex items-center justify-end space-x-2">
                    <span>{isAdmin ? 'Ações de Validação (ADM)' : 'Status da Validação'}</span>
                  </div>
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-stone-100 text-xs text-stone-700">
              {displayedObligations.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-10 text-center text-stone-400">
                    Nenhuma apuração habilitada para este cliente.
                  </td>
                </tr>
              ) : (
                displayedObligations.map((obrigacao, index) => {
                  const key = `${client.id}::${obrigacao}::${selectedComp}`;
                  const val = inputValues[key] !== undefined ? inputValues[key] : '';
                  const displayVal = localInputBuffer[key] !== undefined ? localInputBuffer[key] : val;
                  const isExactOk = (displayVal || '').trim().toUpperCase() === 'OK';
                  const isNA = isApuracaoNA(displayVal);
                  const isOk = isExactOk || isNA;
                  const isItemValidated = isObligationValidated(obrigacao);
                  const isReviewFlagged = checkObligationNeedsReview(obrigacao);

                  return (
                    <tr
                      key={obrigacao}
                      className={`transition-colors ${
                        isModalGrayMode
                          ? 'hover:bg-stone-50/80'
                          : 'hover:bg-amber-50/20'
                      } ${
                        isModalGrayMode
                          ? isItemValidated
                            ? 'bg-stone-50/50'
                            : isOk
                            ? 'bg-stone-50/30'
                            : ''
                          : isItemValidated
                          ? 'bg-emerald-50/20'
                          : isOk
                          ? 'bg-slate-50/40'
                          : ''
                      } ${
                        isReviewFlagged
                          ? isModalGrayMode
                            ? 'bg-stone-100/40'
                            : 'bg-rose-50/30'
                          : ''
                      }`}
                    >
                      {/* Índice */}
                      <td className="py-1.5 px-4 text-center font-mono text-[10px] text-stone-400">
                        {String(index + 1).padStart(2, '0')}
                      </td>

                      {/* Nome da Obrigação */}
                      <td className={`py-1.5 px-4 font-semibold ${isModalGrayMode ? 'text-stone-700' : 'text-stone-900'}`}>
                        <div className="flex items-center space-x-1.5 flex-wrap gap-y-1">
                          <span>{obrigacao}</span>
                          {FOLHA_PAGAMENTO_OBLIGATIONS.includes(obrigacao) && (
                            <span
                              className={`text-[9px] font-bold px-1.5 py-0.2 rounded border ${
                                isModalGrayMode
                                  ? 'bg-stone-100 text-stone-600 border-stone-300'
                                  : 'bg-amber-100 text-amber-900 border-amber-300'
                              }`}
                            >
                              FOPAG
                            </span>
                          )}
                          {isReviewFlagged && (
                            <button
                              type="button"
                              onClick={() => {
                                setViewNoteModal({
                                  isOpen: true,
                                  title: `Pendência: ${obrigacao}`,
                                  subtitle: `${client.razao_social} • Competência: ${selectedComp.toUpperCase()}`,
                                  notes: currentValidation?.review_notes || 'Favor revisar as etapas desta obrigação.',
                                  adminName: currentValidation?.reviewed_by_name || 'Gestor ADM',
                                  adminDate: currentValidation?.reviewed_at || undefined,
                                });
                              }}
                              title={currentValidation?.review_notes ? `Motivo ADM: ${currentValidation.review_notes}` : 'Ver motivo da pendência'}
                              className={`inline-flex items-center space-x-1 text-[9px] font-bold px-1.5 py-0.2 rounded border cursor-pointer transition-colors shadow-2xs ${
                                isModalGrayMode
                                  ? 'bg-stone-100 hover:bg-stone-200 text-stone-700 border-stone-300'
                                  : 'bg-rose-100 hover:bg-rose-200 text-rose-800 border-rose-300'
                              }`}
                            >
                              <AlertTriangle className={`w-2.5 h-2.5 ${isModalGrayMode ? 'text-stone-600' : 'text-rose-600'}`} />
                              <span>Revisar</span>
                              <MessageSquare className={`w-2.5 h-2.5 ${isModalGrayMode ? 'text-stone-600' : 'text-rose-600'}`} />
                            </button>
                          )}
                        </div>
                      </td>

                      {/* Competência Atual */}
                      <td className="py-1.5 px-4 text-center font-mono text-[11px] text-stone-600 uppercase">
                        {selectedComp}
                      </td>

                      {/* Status da Apuração: Editável com OK, N/A ou vazio */}
                      <td className="py-1.5 px-4 text-center whitespace-nowrap">
                        <div className="inline-flex items-center justify-center space-x-1.5">
                          <input
                            type="text"
                            value={displayVal}
                            onChange={(e) => handleInputChange(obrigacao, e.target.value)}
                            onBlur={(e) => handleInputBlurOrSubmit(obrigacao, e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') {
                                e.currentTarget.blur();
                              }
                            }}
                            placeholder="OK"
                            className={`w-14 px-2 py-0.5 text-center text-xs font-mono font-bold rounded border uppercase transition-colors focus:outline-none focus:ring-1 ${
                              isModalGrayMode
                                ? 'bg-stone-50 border-stone-300 text-stone-600 focus:ring-stone-400'
                                : isNA
                                ? 'bg-teal-50 border-teal-400 text-teal-800 focus:ring-teal-500'
                                : isExactOk
                                ? 'bg-emerald-50 border-emerald-400 text-emerald-800 focus:ring-emerald-500'
                                : 'bg-white border-stone-300 text-stone-700 placeholder-stone-300 focus:border-[#C5A059] focus:ring-[#C5A059]'
                            }`}
                            title='Digite "OK", "N/A" para concluído/validado ou deixe vazio para pendente'
                          />

                          <button
                            type="button"
                            onClick={() => handleToggleStatus(obrigacao)}
                            className={`inline-flex items-center space-x-1 px-2 py-0.5 rounded text-[11px] font-bold transition-all cursor-pointer border ${
                              isModalGrayMode
                                ? isExactOk
                                  ? 'bg-stone-500 hover:bg-stone-600 text-white border-stone-500'
                                  : 'bg-stone-50 hover:bg-stone-100 text-stone-500 hover:text-stone-700 border-stone-200'
                                : isExactOk
                                ? 'bg-emerald-600 hover:bg-emerald-700 text-white border-emerald-600'
                                : 'bg-stone-50 hover:bg-amber-50 text-stone-500 hover:text-stone-800 border-stone-200'
                            }`}
                            title="Alternar entre OK e Pendente"
                          >
                            {isExactOk ? (
                              <>
                                <Check className="w-3 h-3" />
                                <span>OK</span>
                              </>
                            ) : isNA ? (
                              <span>OK</span>
                            ) : (
                              <>
                                <Clock className="w-3 h-3 text-stone-400" />
                                <span>PENDENTE</span>
                              </>
                            )}
                          </button>

                          <button
                            type="button"
                            onClick={() => handleToggleNA(obrigacao)}
                            className={`inline-flex items-center space-x-1 px-2 py-0.5 rounded text-[11px] font-bold transition-all cursor-pointer border ${
                              isModalGrayMode
                                ? isNA
                                  ? 'bg-stone-500 hover:bg-stone-600 text-white border-stone-500'
                                  : 'bg-stone-50 hover:bg-stone-100 text-stone-500 hover:text-stone-700 border-stone-200'
                                : isNA
                                ? 'bg-teal-600 hover:bg-teal-700 text-white border-teal-600'
                                : 'bg-stone-50 hover:bg-teal-50 text-stone-500 hover:text-teal-800 border-stone-200'
                            }`}
                            title="Marcar ou desmarcar como N/A (Não se aplica — considerado validado)"
                          >
                            {isNA && <Check className="w-3 h-3" />}
                            <span>N/A</span>
                          </button>
                        </div>
                      </td>

                      {/* 2. STATUS DA VALIDAÇÃO: Checkbox/Tick e Badge de Validação */}
                      <td className="py-1.5 px-4 text-right whitespace-nowrap">
                        <div className="inline-flex items-center justify-end space-x-2">
                          {isItemValidated ? (
                            <span
                              className={`inline-flex items-center space-x-1 px-2 py-0.5 rounded-full text-[10px] font-bold border ${
                                isModalGrayMode
                                  ? 'bg-stone-100 text-stone-600 border-stone-300'
                                  : 'bg-emerald-100 text-emerald-800 border-emerald-300'
                              }`}
                            >
                              <ShieldCheck className={`w-3 h-3 ${isModalGrayMode ? 'text-stone-500' : 'text-emerald-600'}`} />
                              <span>Validado ADM</span>
                            </span>
                          ) : isReviewFlagged ? (
                            <button
                              type="button"
                              onClick={() => {
                                setViewNoteModal({
                                  isOpen: true,
                                  title: `Pendência: ${obrigacao}`,
                                  subtitle: `${client.razao_social} • Competência: ${selectedComp.toUpperCase()}`,
                                  notes: currentValidation?.review_notes || 'Favor revisar as etapas desta obrigação.',
                                  adminName: currentValidation?.reviewed_by_name || 'Gestor ADM',
                                  adminDate: currentValidation?.reviewed_at || undefined,
                                });
                              }}
                              title={currentValidation?.review_notes ? `Motivo ADM: ${currentValidation.review_notes}` : 'Clique para ver o motivo da pendência'}
                              className={`inline-flex items-center space-x-1 px-2 py-0.5 rounded-full text-[10px] font-bold border cursor-pointer transition-colors shadow-2xs ${
                                isModalGrayMode
                                  ? 'bg-stone-100 hover:bg-stone-200 text-stone-700 border-stone-300'
                                  : 'bg-rose-100 hover:bg-rose-200 text-rose-800 border-rose-300'
                              }`}
                            >
                              <AlertTriangle className={`w-3 h-3 ${isModalGrayMode ? 'text-stone-600' : 'text-rose-600'}`} />
                              <span>Pendente Revisão</span>
                              <MessageSquare className={`w-2.5 h-2.5 ${isModalGrayMode ? 'text-stone-600' : 'text-rose-600'}`} />
                            </button>
                          ) : isOk ? (
                            isObligationForAdm(obrigacao) ? (
                              <span className="inline-flex items-center space-x-1 px-2 py-0.5 rounded-full text-[10px] font-medium bg-slate-100 text-slate-700 border border-slate-300">
                                <Clock className="w-2.5 h-2.5 text-slate-400" />
                                <span>Aguardando ADM</span>
                              </span>
                            ) : (
                              <span className="inline-flex items-center space-x-1 px-2 py-0.5 rounded-full text-[10px] font-medium bg-emerald-50 text-emerald-700 border border-emerald-200">
                                <Check className="w-2.5 h-2.5 text-emerald-600" />
                                <span>Concluído</span>
                              </span>
                            )
                          ) : (
                            <span className="text-[10px] text-stone-400">Não apurado</span>
                          )}

                          {/* Botões Aprovado e Pendente para perfil Admin */}
                          {isAdmin ? (
                            isObligationForAdm(obrigacao) ? (
                              <div className="inline-flex items-center space-x-1.5">
                                <button
                                  type="button"
                                  onClick={() => handleApproveObligation(obrigacao)}
                                  className={`inline-flex items-center space-x-1 px-2.5 py-1 rounded-md text-[11px] font-bold transition-all cursor-pointer border shadow-2xs ${
                                    isModalGrayMode
                                      ? isItemValidated
                                        ? 'bg-stone-500 text-white border-stone-600'
                                        : 'bg-stone-100 hover:bg-stone-200 text-stone-600 border-stone-300'
                                      : isItemValidated
                                      ? 'bg-emerald-600 text-white border-emerald-700 shadow-emerald-200'
                                      : 'bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border-emerald-200 hover:border-emerald-300'
                                  }`}
                                  title={`Aprovar apuração de ${obrigacao}`}
                                >
                                  <ShieldCheck className="w-3.5 h-3.5" />
                                  <span>Aprovado</span>
                                </button>

                                <button
                                  type="button"
                                  onClick={() => handleOpenPendingModal(obrigacao)}
                                  className={`inline-flex items-center space-x-1 px-2.5 py-1 rounded-md text-[11px] font-bold transition-all cursor-pointer border shadow-2xs ${
                                    isModalGrayMode
                                      ? isReviewFlagged
                                        ? 'bg-stone-500 text-white border-stone-600'
                                        : 'bg-stone-50 hover:bg-stone-100 text-stone-500 border-stone-200'
                                      : isReviewFlagged
                                      ? 'bg-rose-600 text-white border-rose-700 shadow-rose-200'
                                      : 'bg-rose-50 hover:bg-rose-100 text-rose-700 border-rose-200 hover:border-rose-300'
                                  }`}
                                  title={`Apontar pendência e notificar analista sobre ${obrigacao}`}
                                >
                                  <AlertTriangle className="w-3.5 h-3.5" />
                                  <span>Pendente</span>
                                </button>
                              </div>
                            ) : (
                              <span className="text-[10px] text-stone-400 font-medium italic">
                                Rotina Operacional
                              </span>
                            )
                          ) : (
                            <span className="text-[10px] text-stone-400 italic">Validação do Administrador</span>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* 3. RODAPÉ INFORMATIVO */}
        <div className="p-3 px-6 bg-stone-50 border-t border-stone-200/70 flex flex-wrap items-center justify-between text-[11px] text-stone-500 gap-3 rounded-b-2xl">
          <div>
            Competência <strong>{selectedComp.toUpperCase()}</strong>: <strong>{percentInMonth}%</strong> concluído ({okCountInMonth}/{totalInMonth} apurações).
            {validatedObligationsCount > 0 && (
              <span className={`ml-1 font-bold ${isValidadoEEnviadoCompetencia ? 'text-emerald-700' : isCompetencia100Validada ? 'text-blue-700' : 'text-stone-500'}`}>
                • {isValidadoEEnviadoCompetencia ? '100% Homologado e Enviado ao Cliente' : isCompetencia100Validada ? '100% Homologado (Pendente de Envio)' : `${validatedObligationsCount}/${admObligations.length} validadas pelo ADM (Aguardando ADM)`}
              </span>
            )}
          </div>

          <div className="flex items-center space-x-2">
            <button
              type="button"
              onClick={onClose}
              className="inline-flex items-center space-x-1.5 px-4 py-2 rounded-xl text-xs font-bold transition-all shadow-xs cursor-pointer bg-white hover:bg-stone-100 text-stone-700 border border-stone-200"
            >
              <span>Fechar</span>
            </button>
          </div>
        </div>
      </div>

      {/* MODAL DE CONFIRMAÇÃO DE PENDÊNCIA (Item 7) */}
      {pendingModalOpen && (
        <div className="fixed inset-0 z-60 bg-stone-900/60 backdrop-blur-xs flex items-center justify-center p-4 animate-in fade-in duration-150">
          <div className="bg-white rounded-2xl shadow-2xl border border-stone-200 w-full max-w-md p-6 animate-in zoom-in-95">
            <div className="flex items-center space-x-3 text-rose-600 mb-3">
              <div className="p-2 rounded-xl bg-rose-50 border border-rose-200">
                <AlertTriangle className="w-6 h-6" />
              </div>
              <div>
                <h4 className="text-base font-bold text-stone-900">Confirmar Apontamento de Pendência</h4>
                <p className="text-xs text-stone-500">
                  {client.razao_social} • {selectedComp.toUpperCase()}
                </p>
              </div>
            </div>

            <div className="bg-stone-50 rounded-xl p-3 border border-stone-200 text-xs text-stone-700 mb-4 space-y-1">
              <p>
                <strong>Obrigação:</strong> <span className="font-semibold text-rose-700">{pendingObligationTarget}</span>
              </p>
              <p className="text-[11px] text-stone-500">
                Ao confirmar, o status &quot;OK&quot; atual da apuração será <strong>desabilitado</strong> e uma notificação imediata será disparada para o analista responsável com os detalhes do cliente e da obrigação.
              </p>
            </div>

            <div className="mb-4">
              <label className="block text-xs font-semibold text-stone-700 mb-1">
                Motivo / Detalhes da Pendência (opcional):
              </label>
              <textarea
                value={pendingReason}
                onChange={(e) => setPendingReason(e.target.value)}
                placeholder="Ex: Valor da guia diverge da folha, favor recalcular..."
                rows={3}
                className="w-full text-xs rounded-xl border border-stone-300 p-2.5 focus:outline-none focus:ring-2 focus:ring-rose-500 focus:border-rose-500"
              />
            </div>

            <div className="flex items-center justify-end space-x-2 pt-2 border-t border-stone-100">
              <button
                type="button"
                disabled={pendingSubmitting}
                onClick={() => {
                  setPendingModalOpen(false);
                  setPendingObligationTarget(null);
                  setPendingReason('');
                }}
                className="px-4 py-2 text-xs font-semibold text-stone-600 hover:text-stone-800 bg-stone-100 hover:bg-stone-200 rounded-xl transition-colors cursor-pointer"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={pendingSubmitting}
                onClick={handleConfirmPending}
                className="px-4 py-2 text-xs font-bold text-white bg-rose-600 hover:bg-rose-700 rounded-xl shadow-xs transition-colors flex items-center space-x-1.5 cursor-pointer disabled:opacity-50"
              >
                <AlertTriangle className="w-3.5 h-3.5" />
                <span>{pendingSubmitting ? 'Registrando...' : 'Confirmar Pendência'}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL DE VISUALIZAÇÃO DO MOTIVO DA PENDÊNCIA (ADM) */}
      {viewNoteModal && viewNoteModal.isOpen && (
        <div className="fixed inset-0 z-70 bg-stone-900/60 backdrop-blur-xs flex items-center justify-center p-4 animate-in fade-in duration-150">
          <div className="bg-white rounded-2xl p-6 max-w-md w-full shadow-2xl border border-rose-200 animate-in zoom-in-95 duration-150 space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center space-x-3">
                <div className="w-10 h-10 rounded-xl bg-rose-100 text-rose-600 border border-rose-200 flex items-center justify-center shrink-0">
                  <MessageSquare className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-sm font-bold text-stone-900">
                    {viewNoteModal.title}
                  </h3>
                  {viewNoteModal.subtitle && (
                    <p className="text-xs text-stone-500">
                      {viewNoteModal.subtitle}
                    </p>
                  )}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setViewNoteModal(null)}
                className="p-1 rounded-lg text-stone-400 hover:text-stone-700 hover:bg-stone-100 transition-colors cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="bg-rose-50/60 rounded-xl p-3.5 border border-rose-200 text-xs text-rose-950 space-y-2">
              <p className="font-semibold text-rose-900 flex items-center space-x-1.5">
                <AlertTriangle className="w-3.5 h-3.5 text-rose-600" />
                <span>Observação registrada pelo Gestor ADM:</span>
              </p>
              <div className="bg-white p-3 rounded-lg border border-rose-200 text-xs text-stone-800 font-normal whitespace-pre-wrap leading-relaxed shadow-2xs">
                {viewNoteModal.notes || 'Nenhuma observação por escrito foi inserida.'}
              </div>
              {viewNoteModal.adminName && (
                <div className="flex items-center justify-between text-[11px] text-stone-500 pt-1">
                  <span>Apontado por: <strong className="text-stone-700">{viewNoteModal.adminName}</strong></span>
                  {viewNoteModal.adminDate && (
                    <span>em {new Date(viewNoteModal.adminDate).toLocaleString('pt-BR')}</span>
                  )}
                </div>
              )}
            </div>

            <div className="flex items-center justify-end pt-2 border-t border-stone-100">
              <button
                type="button"
                onClick={() => setViewNoteModal(null)}
                className="px-4 py-2 text-xs font-semibold text-stone-700 hover:text-stone-900 bg-stone-100 hover:bg-stone-200 rounded-xl transition-colors cursor-pointer"
              >
                Fechar
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
