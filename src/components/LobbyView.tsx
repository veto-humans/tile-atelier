import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { CaretDown, Copy, PencilSimple, Question, SignOut, X, Check } from '@phosphor-icons/react';
import type { GameSnapshot } from '../lib/game-client';
import { gameStore, loadSavedAlias } from '../lib/game-client';
import { captureElementRect, type OriginRect } from '../lib/origin-anim';
import { soundEngine } from '../lib/sound';
import { BOT_NAMES, CURATED_ALIASES, MAX_PLAYERS, TEMPO_PRESETS } from '../shared/constants';
import { assignPersonas, personaMap, preferredPersona, type PersonaId } from '../shared/personas';
import type { BotCountOption, RoomConfig } from '../shared/types';
import { Avatar } from './Avatar';
import { Combobox, type ComboboxOption } from './Combobox';
import { PersonaPicker } from './PersonaPicker';
import { RulesSheet } from './RulesSheet';
import { SegmentedControl } from './SegmentedControl';
import { SettingsMenu } from './SettingsMenu';

interface LobbyViewProps {
  snapshot: GameSnapshot;
  theme: 'light' | 'dark';
  onToggleTheme: () => void;
}

interface InvitePreviewState {
  status: 'checking' | 'ready' | 'not-found' | 'already-started' | 'rejoin';
  phase?: string;
  playerCount?: number;
}

function tempoSummary(turnSeconds: number): string {
  return turnSeconds === 0 ? '不限時' : `每回合 ${turnSeconds} 秒`;
}

export function LobbyView({ snapshot, theme, onToggleTheme }: LobbyViewProps) {
  const [alias, setAlias] = useState(() => loadSavedAlias());
  const [pendingInviteCode, setPendingInviteCode] = useState<string | null>(() => {
    if (typeof window === 'undefined') return null;
    const params = new URLSearchParams(window.location.search);
    const code = (params.get('room') ?? '').trim().toUpperCase();
    return /^[A-Z2-9]{6}$/.test(code) ? code : null;
  });
  const [invitePreview, setInvitePreview] = useState<InvitePreviewState | null>(null);
  const [joinCode, setJoinCode] = useState(() => {
    if (typeof window === 'undefined') return '';
    const params = new URLSearchParams(window.location.search);
    return (params.get('room') ?? '').toUpperCase().slice(0, 6);
  });
  const [tempoId, setTempoId] = useState('standard');
  const [botCount, setBotCount] = useState<BotCountOption>(2);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [busyAction, setBusyAction] = useState<'create' | 'join' | null>(null);
  const [lobbyError, setLobbyError] = useState<string | null>(null);
  const [copiedInvite, setCopiedInvite] = useState(false);

  // Inline rename state inside waiting room
  const [editingWaitingName, setEditingWaitingName] = useState(false);
  const [waitingNameDraft, setWaitingNameDraft] = useState('');
  const isWaitingImeRef = useRef(false);

  const [showRules, setShowRules] = useState(false);
  const [rulesRect, setRulesRect] = useState<OriginRect | null>(null);
  const rulesBtnRef = useRef<HTMLButtonElement>(null);

  // Fetch metadata for invited room without auto-joining
  useEffect(() => {
    if (!pendingInviteCode || snapshot.mode !== 'none') return;
    let active = true;
    setInvitePreview({ status: 'checking' });
    gameStore
      .fetchRoomInfo(pendingInviteCode)
      .then((info) => {
        if (!active) return;
        if (!info || !info.exists) {
          setInvitePreview({ status: 'not-found' });
        } else if (info.seated) {
          // This device already has a seat here (left mid-game, or reloaded): offer it back
          setInvitePreview({ status: 'rejoin', playerCount: info.playerCount, phase: info.phase });
        } else if (info.phase && info.phase !== 'lobby') {
          setInvitePreview({ status: 'already-started', playerCount: info.playerCount });
        } else {
          setInvitePreview({ status: 'ready', playerCount: info.playerCount ?? 0 });
        }
      })
      .catch(() => {
        if (active) setInvitePreview({ status: 'not-found' });
      });
    return () => {
      active = false;
    };
  }, [pendingInviteCode, snapshot.mode]);

  // Names only: the face is picked separately by tapping it
  const aliasOptions: ComboboxOption[] = useMemo(() => {
    const list: ComboboxOption[] = CURATED_ALIASES.map((name) => ({ value: name, label: name }));
    if (!CURATED_ALIASES.includes(alias)) {
      list.unshift({ value: alias, label: alias, detail: '自訂暱稱' });
    }
    return list;
  }, [alias]);

  const tempoOptions: ComboboxOption[] = useMemo(
    () =>
      TEMPO_PRESETS.map((p) => ({
        value: p.id,
        label: p.label,
        detail: p.detail,
      })),
    []
  );

  const activeTempo = useMemo(
    () => TEMPO_PRESETS.find((p) => p.id === tempoId) ?? TEMPO_PRESETS[0],
    [tempoId]
  );

  // Solo table preview: me first, then the bots, the same seat order startLocalSolo uses
  const myPick = snapshot.myPersonaPick;
  const soloSeatNames = useMemo(
    () => [alias, ...BOT_NAMES.slice(0, botCount)],
    [alias, botCount]
  );
  const soloPersonas = useMemo(
    () => assignPersonas(soloSeatNames.map((name, i) => ({ name, persona: i === 0 ? myPick : null }))),
    [soloSeatNames, myPick]
  );
  // Until you pick one, your face follows your nickname
  const myPersona: PersonaId = myPick ?? preferredPersona(alias);

  const handleAliasChange = (nextName: string) => {
    setAlias(nextName);
    gameStore.setPlayerName(nextName);
  };

  const buildCurrentConfig = (): RoomConfig => ({
    turnSeconds: activeTempo.turnSeconds,
    iceBreakPoints: 30,
    botCount,
  });

  const handleCreateRoom = async () => {
    setLobbyError(null);
    setBusyAction('create');
    gameStore.commitPlayerName(alias);
    try {
      const code = await gameStore.createOnlineRoom({
        ...buildCurrentConfig(),
        botCount: 0,
      });
      setPendingInviteCode(null);
      const url = new URL(window.location.href);
      url.searchParams.set('room', code);
      window.history.replaceState({}, '', url.toString());
    } catch (err) {
      setLobbyError(err instanceof Error ? err.message : '開桌失敗，請確認網路連線');
    } finally {
      setBusyAction(null);
    }
  };

  const handleConfirmInviteJoin = () => {
    if (!pendingInviteCode) return;
    setLobbyError(null);
    setBusyAction('join');
    gameStore.commitPlayerName(alias);
    gameStore.connectOnlineRoom(pendingInviteCode);
    setPendingInviteCode(null);
    setBusyAction(null);
  };

  const handleCancelInvite = () => {
    setPendingInviteCode(null);
    setInvitePreview(null);
    setJoinCode('');
    const url = new URL(window.location.href);
    url.searchParams.delete('room');
    window.history.replaceState({}, '', url.toString());
  };

  const handleJoinRoom = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = joinCode.trim().toUpperCase();
    if (!/^[A-Z2-9]{6}$/.test(clean)) {
      setLobbyError('房號是 6 碼英文和數字，例如 K7M4P9');
      return;
    }
    setLobbyError(null);
    setBusyAction('join');
    gameStore.commitPlayerName(alias);
    try {
      const info = await gameStore.fetchRoomInfo(clean);
      if (!info || !info.exists) {
        setLobbyError(`找不到房號 ${clean}，請朋友再確認一次代碼`);
        setBusyAction(null);
        return;
      }
      if (info.phase && info.phase !== 'lobby' && !info.seated) {
        setLobbyError(`房號 ${clean} 這一桌已經開打，沒辦法中途加入`);
        setBusyAction(null);
        return;
      }
      const url = new URL(window.location.href);
      url.searchParams.set('room', clean);
      window.history.replaceState({}, '', url.toString());
      gameStore.connectOnlineRoom(clean);
    } catch {
      setLobbyError('連不上牌室伺服器，請稍後再試');
    } finally {
      setBusyAction(null);
    }
  };

  const handleStartSolo = () => {
    setLobbyError(null);
    gameStore.commitPlayerName(alias);
    soundEngine.playCommit(false);
    gameStore.startLocalSolo(buildCurrentConfig());
  };

  const handleLeaveRoom = () => {
    setEditingWaitingName(false);
    setPendingInviteCode(null);
    gameStore.disconnect();
    const url = new URL(window.location.href);
    url.searchParams.delete('room');
    window.history.replaceState({}, '', url.toString());
  };

  const waitingRoom = snapshot.mode === 'online' && snapshot.room?.phase === 'lobby' ? snapshot.room : null;
  const meInWaiting = waitingRoom?.players.find((p) => p.id === waitingRoom.myPlayerId);
  const hostInWaiting = waitingRoom?.players.find((p) => p.isHost);
  const waitingPersonas = useMemo(
    () => personaMap(waitingRoom?.players ?? []),
    [waitingRoom?.players]
  );
  // Faces the others are wearing, so the picker can show them as taken
  const waitingTakenBy = useMemo(() => {
    const taken: Partial<Record<PersonaId, string>> = {};
    for (const p of waitingRoom?.players ?? []) {
      if (p.id === waitingRoom?.myPlayerId) continue;
      const face = waitingPersonas.get(p.id);
      if (face) taken[face] = p.name;
    }
    return taken;
  }, [waitingRoom?.players, waitingRoom?.myPlayerId, waitingPersonas]);

  const handleCopyShareLink = async () => {
    if (!waitingRoom) return;
    const shareUrl = `${window.location.origin}/?room=${waitingRoom.roomCode}`;
    try {
      await navigator.clipboard.writeText(shareUrl);
      setCopiedInvite(true);
      window.setTimeout(() => setCopiedInvite(false), 2400);
    } catch {
      // ignore
    }
  };

  const commitWaitingRename = () => {
    const clean = waitingNameDraft.trim().slice(0, 18);
    if (clean) {
      setAlias(clean);
      gameStore.commitPlayerName(clean);
    }
    setEditingWaitingName(false);
  };

  const errorText =
    lobbyError ?? (snapshot.feedback?.kind === 'err' ? snapshot.feedback.text : null);

  return (
    <div className="min-h-[100dvh] w-full bg-[var(--surface-canvas)] safe-top safe-bottom safe-x">
      <div className="mx-auto flex min-h-[100dvh] w-full max-w-[1120px] flex-col justify-between py-4 sm:py-8">
        <header className="flex items-center justify-end gap-1.5 pb-6">
          <button
            ref={rulesBtnRef}
            type="button"
            onClick={() => {
              setRulesRect(captureElementRect(rulesBtnRef.current));
              setShowRules(true);
            }}
            className="btn btn-icon-text btn-utility"
          >
            <Question size={17} weight="bold" />
            <span>規則</span>
          </button>
          <SettingsMenu theme={theme} onToggleTheme={onToggleTheme} />
        </header>

        <main className="my-auto grid grid-cols-1 items-center gap-10 py-4 lg:grid-cols-[1.08fr_0.92fr] lg:gap-14">
          {/* Left: the one line only we can say, then who you are at the table */}
          <div className="flex flex-col gap-8">
            <div className="space-y-4">
              <h1 className="heading-balance text-[32px] font-extrabold tracking-[var(--tracking-display)] text-[var(--ink-1)] sm:text-[42px] lg:text-[46px]">
                把整桌牌拆開重組，
                <br />
                單手也從容。
              </h1>

              <p className="prose-cjk text-[15px] text-[var(--ink-2)]">
                為手機與平板做的數字組牌室。不用註冊，開桌就有六碼房號；拖曳或單手點選都能出牌，確認出牌前隨時一鍵還原。
              </p>
            </div>

            <div className="flex max-w-[26rem] flex-col gap-2">
              <div className="flex items-end gap-3">
                <AnimatePresence mode="popLayout" initial={false}>
                  <motion.span
                    key={myPersona}
                    initial={{ opacity: 0, scale: 0.8, y: 4 }}
                    animate={{ opacity: 1, scale: 1, y: 0 }}
                    exit={{ opacity: 0, scale: 0.8 }}
                    transition={{ type: 'spring', stiffness: 460, damping: 30 }}
                    className="mb-px"
                  >
                    <PersonaPicker
                      persona={myPersona}
                      size={48}
                      onPick={(p) => gameStore.setPlayerPersona(p)}
                    />
                  </motion.span>
                </AnimatePresence>
                <div className="min-w-0 flex-1">
                  <Combobox
                    label="你的暱稱"
                    value={alias}
                    options={aliasOptions}
                    allowCustom
                    placeholder="輸入暱稱，或展開挑一個"
                    onChange={handleAliasChange}
                  />
                </div>
              </div>
              <p className="text-[12px] text-[var(--ink-3)]">
                點小臉可以換一張。
              </p>
            </div>
          </div>

          {/* Right: the action tray (招牌資產：同心雙層托盤) */}
          <div className="bezel-card-outer w-full">
            <div className="bezel-card-inner p-5 sm:p-7">
              {waitingRoom ? (
                /* ── Waiting room ── */
                <div className="flex flex-col gap-6">
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex flex-col gap-1">
                      <span className="field-label">牌室代碼</span>
                      <motion.span
                        layoutId="room-pill"
                        className="font-mono-code text-[26px] font-extrabold leading-none tracking-[var(--tracking-room-code)] text-[var(--ink-1)]"
                      >
                        {waitingRoom.roomCode}
                      </motion.span>
                    </div>

                    <button
                      type="button"
                      onClick={handleLeaveRoom}
                      className="btn btn-icon-text btn-text -mr-2"
                    >
                      <SignOut size={16} weight="bold" />
                      <span>離開</span>
                    </button>
                  </div>

                  <div className="-mt-2 flex flex-wrap items-center gap-x-3 gap-y-1">
                    <button
                      type="button"
                      onClick={handleCopyShareLink}
                      className="btn btn-icon-text btn-secondary"
                    >
                      <Copy size={15} weight="bold" />
                      <span>複製邀請連結</span>
                    </button>
                    <span
                      aria-live="polite"
                      className="flex items-center gap-1 text-[12px] font-semibold text-[var(--status-ok)]"
                    >
                      {copiedInvite && (
                        <>
                          <Check size={13} weight="bold" />
                          已複製，傳給朋友就能入座
                        </>
                      )}
                    </span>
                  </div>

                  {/* Seats: who is here, who is coming, who is AI */}
                  <section aria-labelledby="seat-title" className="flex flex-col gap-2">
                    <div className="flex items-baseline justify-between">
                      <h3 id="seat-title" className="field-label">
                        牌桌座位
                      </h3>
                      <span className="tabular-nums text-[12px] text-[var(--ink-3)]">
                        {waitingRoom.players.length} / {MAX_PLAYERS}
                      </span>
                    </div>

                    <ul className="grid grid-cols-1 gap-x-5 gap-y-1 sm:grid-cols-2">
                      {waitingRoom.players.map((p, idx) => {
                        const isMe = p.id === waitingRoom.myPlayerId;
                        const isEditingMe = isMe && editingWaitingName;
                        const role = p.isHost ? '房主' : p.isBot ? 'AI 補位' : '牌友';
                        return (
                          <motion.li
                            key={p.id}
                            initial={{ opacity: 0, y: 6 }}
                            animate={{ opacity: 1, y: 0 }}
                            transition={{ delay: idx * 0.045, type: 'spring', stiffness: 420, damping: 32 }}
                            className="flex min-h-[52px] items-center gap-3"
                          >
                            {isMe ? (
                              <PersonaPicker
                                persona={waitingPersonas.get(p.id) ?? myPersona}
                                size={36}
                                takenBy={waitingTakenBy}
                                onPick={(face) => gameStore.setPlayerPersona(face)}
                              />
                            ) : (
                              <Avatar
                                persona={waitingPersonas.get(p.id)}
                                mood={p.connected ? 'calm' : 'away'}
                                size={36}
                              />
                            )}
                            {isEditingMe ? (
                              <div className="flex min-w-0 flex-1 items-center gap-1">
                                <input
                                  type="text"
                                  autoFocus
                                  maxLength={18}
                                  value={waitingNameDraft}
                                  onCompositionStart={() => {
                                    isWaitingImeRef.current = true;
                                  }}
                                  onCompositionEnd={(e) => {
                                    isWaitingImeRef.current = false;
                                    setWaitingNameDraft(e.currentTarget.value);
                                  }}
                                  onChange={(e) => setWaitingNameDraft(e.target.value)}
                                  onKeyDown={(e) => {
                                    if (isWaitingImeRef.current || e.nativeEvent.isComposing) return;
                                    if (e.key === 'Enter') {
                                      e.preventDefault();
                                      commitWaitingRename();
                                    } else if (e.key === 'Escape') {
                                      setEditingWaitingName(false);
                                    }
                                  }}
                                  aria-label="新暱稱"
                                  className="input-slot min-h-[44px] min-w-0 flex-1 rounded-[12px] px-3 text-[14px] font-semibold"
                                />
                                <button
                                  type="button"
                                  onClick={commitWaitingRename}
                                  aria-label="儲存暱稱"
                                  className="btn btn-icon btn-primary"
                                >
                                  <Check size={16} weight="bold" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setEditingWaitingName(false)}
                                  aria-label="不改了"
                                  className="btn btn-icon btn-text"
                                >
                                  <X size={15} weight="bold" />
                                </button>
                              </div>
                            ) : (
                              <>
                                <div className="flex min-w-0 flex-1 flex-col">
                                  <span className="flex min-w-0 items-baseline text-[14px] font-semibold text-[var(--ink-1)]">
                                    <span className="truncate">{p.name}</span>
                                    {isMe && (
                                      <span className="shrink-0 font-medium text-[var(--ink-3)]">（你）</span>
                                    )}
                                  </span>
                                  <span className="text-[12px] text-[var(--ink-3)]">
                                    {role}
                                    {!p.connected && ' · 離線'}
                                  </span>
                                </div>
                                {isMe && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setWaitingNameDraft(p.name);
                                      setEditingWaitingName(true);
                                    }}
                                    aria-label="改暱稱"
                                    className="btn btn-icon btn-text text-[var(--rose-brand)]"
                                  >
                                    <PencilSimple size={16} weight="bold" />
                                  </button>
                                )}
                              </>
                            )}
                          </motion.li>
                        );
                      })}
                      {Array.from({ length: Math.max(0, MAX_PLAYERS - waitingRoom.players.length) }).map(
                        (_, i) => (
                          <li key={`empty-${i}`} className="flex min-h-[52px] items-center gap-3">
                            <Avatar empty size={36} />
                            <span className="text-[13px] text-[var(--ink-3)]">空位</span>
                          </li>
                        )
                      )}
                    </ul>
                  </section>

                  {meInWaiting?.isHost ? (
                    <div className="flex flex-col gap-4">
                      <SegmentedControl
                        label="不足 4 人時，用 AI 補位"
                        showLabel
                        value={waitingRoom.config.botCount}
                        onChange={(cnt) => gameStore.updateConfig({ botCount: cnt })}
                        options={[
                          { value: 0 as BotCountOption, label: '不補' },
                          { value: 1 as BotCountOption, label: '1 位' },
                          { value: 2 as BotCountOption, label: '2 位' },
                          { value: 3 as BotCountOption, label: '3 位' },
                        ]}
                      />

                      <Combobox
                        label="每回合時限"
                        value={
                          TEMPO_PRESETS.find(
                            (p) => p.turnSeconds === waitingRoom.config.turnSeconds
                          )?.id ?? 'standard'
                        }
                        options={tempoOptions}
                        onChange={(id) => {
                          const preset = TEMPO_PRESETS.find((p) => p.id === id);
                          if (preset) {
                            gameStore.updateConfig({
                              turnSeconds: preset.turnSeconds,
                              iceBreakPoints: 30,
                            });
                          }
                        }}
                      />

                      <div className="flex flex-col gap-2 pt-1">
                        <button
                          type="button"
                          disabled={waitingRoom.players.length < 2}
                          aria-describedby={waitingRoom.players.length < 2 ? 'start-why' : undefined}
                          onClick={() => gameStore.startGame()}
                          className="btn btn-lg btn-primary w-full"
                        >
                          發牌開局
                        </button>
                        {waitingRoom.players.length < 2 && (
                          <p id="start-why" className="text-[12.5px] text-[var(--ink-3)]">
                            至少要 2 位才能開局：等朋友加入，或在上面補 1 位 AI。
                          </p>
                        )}
                      </div>
                    </div>
                  ) : (
                    <p className="flex items-center gap-2.5 text-[13px] font-medium text-[var(--ink-2)]">
                      {hostInWaiting && (
                        <Avatar
                          persona={waitingPersonas.get(hostInWaiting.id)}
                          mood="thinking"
                          size={24}
                        />
                      )}
                      已入座，等 {hostInWaiting?.name ?? '房主'} 發牌開局…
                    </p>
                  )}

                  {errorText && (
                    <p role="alert" className="text-[13px] font-semibold text-[var(--status-err)]">
                      {errorText}
                    </p>
                  )}
                </div>
              ) : pendingInviteCode ? (
                /* ── Invite confirmation (never auto-joins) ── */
                <div className="flex flex-col gap-6">
                  <div className="flex flex-col gap-1.5">
                    <span className="field-label">
                      {invitePreview?.status === 'rejoin' ? '你在這一桌有座位' : '朋友邀你入座'}
                    </span>
                    <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                      <span className="font-mono-code text-[26px] font-extrabold leading-none tracking-[var(--tracking-room-code)] text-[var(--ink-1)]">
                        {pendingInviteCode}
                      </span>
                      <span className="tabular-nums text-[13px] font-semibold text-[var(--ink-2)]">
                        {invitePreview?.status === 'checking'
                          ? '正在查這一桌…'
                          : invitePreview?.status === 'ready'
                          ? `目前 ${invitePreview.playerCount ?? 0} / ${MAX_PLAYERS} 位`
                          : invitePreview?.status === 'already-started'
                          ? '已經開打'
                          : invitePreview?.status === 'rejoin'
                          ? invitePreview.phase === 'lobby'
                            ? '還在等人'
                            : '牌局進行中'
                          : '找不到這一桌'}
                      </span>
                    </div>
                  </div>

                  {invitePreview?.status === 'not-found' ? (
                    <p className="prose-cjk text-[14px] text-[var(--ink-2)]">
                      找不到房號 {pendingInviteCode}，可能已經散場，或代碼打錯了。
                    </p>
                  ) : invitePreview?.status === 'already-started' ? (
                    <p className="prose-cjk text-[14px] text-[var(--ink-2)]">
                      這一桌已經開打，沒辦法中途加入。可以自己開一桌，再把房號傳給朋友。
                    </p>
                  ) : invitePreview?.status === 'rejoin' ? (
                    <p className="flex items-center gap-3 text-[14px] leading-[1.6] text-[var(--ink-2)]">
                      <Avatar persona={myPersona} size={40} />
                      <span>
                        {invitePreview.phase === 'lobby'
                          ? '你的座位還留著，回去就能接著等開局。'
                          : '你的座位和手牌都還留著，回去就能接著打。'}
                      </span>
                    </p>
                  ) : (
                    <p className="flex items-center gap-3 text-[14px] leading-[1.6] text-[var(--ink-2)]">
                      <Avatar persona={myPersona} size={40} />
                      <span>
                        你會以「<span className="font-semibold text-[var(--ink-1)]">{alias}</span>」入座。想換暱稱，先改「你的暱稱」再加入。
                      </span>
                    </p>
                  )}

                  <div className="flex flex-col gap-2.5">
                    <button
                      type="button"
                      disabled={
                        busyAction !== null ||
                        invitePreview?.status === 'checking' ||
                        invitePreview?.status === 'not-found' ||
                        invitePreview?.status === 'already-started'
                      }
                      onClick={handleConfirmInviteJoin}
                      className="btn btn-lg btn-primary w-full"
                    >
                      {invitePreview?.status === 'rejoin' ? '回到我的座位' : '加入這一桌'}
                    </button>

                    <button
                      type="button"
                      onClick={handleCancelInvite}
                      className="btn btn-md btn-secondary w-full"
                    >
                      {invitePreview?.status === 'rejoin' ? '先不回去' : '不加入，回大廳'}
                    </button>
                  </div>
                </div>
              ) : (
                /* ── Fresh lobby ── */
                <div className="flex flex-col">
                  <h2 className="heading-balance text-[19px] font-bold text-[var(--ink-1)]">
                    開桌或加入牌局
                  </h2>

                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={handleCreateRoom}
                    className="btn btn-lg btn-primary mt-5 w-full"
                  >
                    {busyAction === 'create' ? '正在開桌…' : '開一桌連線牌局'}
                  </button>

                  <form onSubmit={handleJoinRoom} className="mt-6 flex flex-col gap-1.5">
                    <label htmlFor="join-code" className="field-label">
                      朋友給的房號
                    </label>
                    <div className="flex items-stretch gap-2">
                      <input
                        id="join-code"
                        type="text"
                        inputMode="text"
                        autoComplete="off"
                        autoCapitalize="characters"
                        maxLength={6}
                        value={joinCode}
                        onChange={(e) =>
                          setJoinCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''))
                        }
                        placeholder="例如 K7M4P9"
                        className="input-slot font-mono-code min-h-[48px] min-w-0 flex-1 rounded-[14px] px-4 text-[16px] font-bold uppercase tracking-[var(--tracking-room-code)] placeholder:font-sans placeholder:text-[14px] placeholder:font-medium placeholder:tracking-normal placeholder:normal-case placeholder:text-[var(--ink-3)]"
                      />
                      <button
                        type="submit"
                        disabled={busyAction !== null}
                        className="btn btn-md btn-secondary px-5"
                      >
                        {busyAction === 'join' ? '連線中…' : '入座'}
                      </button>
                    </div>
                  </form>

                  {/* Solo: show who you'd actually be playing against */}
                  <button
                    type="button"
                    onClick={handleStartSolo}
                    className="btn btn-md btn-secondary mt-8 w-full justify-between pl-3"
                  >
                    <span className="flex items-center gap-2.5">
                      <span className="flex items-center" aria-hidden>
                        {soloPersonas.slice(1).map((persona, i) => (
                          <span
                            key={persona}
                            className="rounded-[11px] bg-[var(--surface-card)]"
                            style={{ marginLeft: i === 0 ? 0 : -9, zIndex: 10 - i }}
                          >
                            <Avatar persona={persona} size={30} />
                          </span>
                        ))}
                      </span>
                      <span>單人與 AI 對局</span>
                    </span>
                    <span className="text-[12px] font-semibold text-[var(--ink-3)]">免連線</span>
                  </button>

                  {/* Progressive disclosure: table settings */}
                  <div className="mt-4">
                    <button
                      type="button"
                      onClick={() => setShowAdvanced((v) => !v)}
                      aria-expanded={showAdvanced}
                      aria-controls="lobby-advanced"
                      className="flex min-h-[44px] w-full items-center justify-between gap-2 rounded-[12px] px-1 text-left transition-colors hover:text-[var(--rose-brand)]"
                    >
                      <span className="flex min-w-0 flex-col">
                        <span className="text-[13px] font-bold text-[var(--ink-1)]">開局設定</span>
                        {!showAdvanced && (
                          <span className="tabular-nums truncate text-[12px] text-[var(--ink-3)]">
                            {tempoSummary(activeTempo.turnSeconds)} · 30 點破冰 · 單人時 {botCount} 位 AI
                          </span>
                        )}
                      </span>
                      <CaretDown
                        size={16}
                        weight="bold"
                        className={`shrink-0 text-[var(--ink-2)] transition-transform ${
                          showAdvanced ? 'rotate-180' : ''
                        }`}
                      />
                    </button>

                    <AnimatePresence initial={false}>
                      {showAdvanced && (
                        <motion.div
                          id="lobby-advanced"
                          initial={{ opacity: 0, height: 0 }}
                          animate={{ opacity: 1, height: 'auto' }}
                          exit={{ opacity: 0, height: 0 }}
                          transition={{ type: 'spring', stiffness: 420, damping: 34 }}
                          className="overflow-hidden"
                        >
                          <div className="flex flex-col gap-5 px-1 pb-1 pt-3">
                            <Combobox
                              label="每回合時限"
                              value={tempoId}
                              options={tempoOptions}
                              onChange={setTempoId}
                            />

                            <div className="flex flex-col gap-2.5">
                              <SegmentedControl
                                label="單人時的 AI 對手"
                                showLabel
                                value={botCount}
                                onChange={setBotCount}
                                options={[
                                  { value: 1 as BotCountOption, label: '1 位' },
                                  { value: 2 as BotCountOption, label: '2 位' },
                                  { value: 3 as BotCountOption, label: '3 位' },
                                ]}
                              />
                              <ul className="flex flex-wrap gap-x-4 gap-y-1.5" aria-label="這局的牌友">
                                {soloSeatNames.map((name, i) => (
                                  <li key={`${name}-${i}`} className="flex items-center gap-1.5">
                                    <Avatar persona={soloPersonas[i]} size={24} />
                                    <span className="text-[12.5px] font-medium text-[var(--ink-2)]">
                                      {i === 0 ? '你' : name}
                                    </span>
                                  </li>
                                ))}
                              </ul>
                            </div>
                          </div>
                        </motion.div>
                      )}
                    </AnimatePresence>
                  </div>

                  {errorText && (
                    <p role="alert" className="mt-4 text-[13px] font-semibold text-[var(--status-err)]">
                      {errorText}
                    </p>
                  )}
                </div>
              )}
            </div>
          </div>
        </main>

        <footer className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 pt-6 text-[12px] text-[var(--ink-3)]">
          <span>單人練牌在瀏覽器裡運算，不需網路；連線牌室閒置一小時後自動關閉。</span>
          <span className="tabular-nums">共 106 張牌</span>
        </footer>
      </div>

      <RulesSheet open={showRules} triggerRect={rulesRect} onClose={() => setShowRules(false)} />
    </div>
  );
}
