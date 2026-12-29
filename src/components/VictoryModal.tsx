import { AnimatePresence, motion } from 'motion/react';
import type { PersonaId } from '../shared/personas';
import type { RoundScoreRow } from '../shared/types';
import { JOKER_PENALTY_POINTS } from '../shared/constants';
import { Avatar } from './Avatar';

interface VictoryModalProps {
  open: boolean;
  winnerName: string;
  /** null when the pool ran out and nobody went out (流局) */
  winnerId: string | null;
  isMeWinner: boolean;
  isHost: boolean;
  rows: RoundScoreRow[];
  personas: Map<string, PersonaId>;
  onRematch: () => void;
  onExit: () => void;
}

/**
 * 牌局結算箋 — the one Lv.3 moment. The winner's face smiles; everyone else stays calm
 * (nobody is shamed for losing). Numbers are a real table: right-aligned, tabular.
 */
export function VictoryModal({
  open,
  winnerName,
  winnerId,
  isMeWinner,
  isHost,
  rows,
  personas,
  onRematch,
  onExit,
}: VictoryModalProps) {
  const hasWinner = winnerId !== null;
  // Keep the name in one piece so the title breaks between phrases, not inside a name
  const title = !hasWinner ? (
    '牌庫摸完了，沒有人清光手牌'
  ) : isMeWinner ? (
    '你先清光了手牌'
  ) : (
    <>
      <span className="inline-block">{winnerName}</span> <span className="inline-block">先清光了手牌</span>
    </>
  );
  const explain = hasWinner
    ? `其他人依手上剩的牌扣分，百搭每張扣 ${JOKER_PENALTY_POINTS} 點；扣掉的點數全部加給贏家。`
    : `每個人依手上剩的牌扣分，百搭每張扣 ${JOKER_PENALTY_POINTS} 點。`;

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          className="fixed inset-0 z-50 flex items-center justify-center bg-[oklch(0.18_0.02_10_/_0.45)] p-4 backdrop-blur-sm"
        >
          <motion.div
            role="dialog"
            aria-modal="true"
            aria-labelledby="victory-title"
            aria-describedby="victory-desc"
            initial={{ opacity: 0, scale: 0.92, y: 18 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.95, y: 12 }}
            transition={{ type: 'spring', stiffness: 400, damping: 30 }}
            className="bezel-card-outer bezel-float w-full max-w-[28rem]"
          >
            <div className="bezel-card-inner p-6">
              <div className="flex items-center gap-4">
                {hasWinner && (
                  <motion.span
                    initial={{ scale: 0.6, rotate: -8, opacity: 0 }}
                    animate={{ scale: 1, rotate: 0, opacity: 1 }}
                    transition={{ delay: 0.12, type: 'spring', stiffness: 380, damping: 16 }}
                  >
                    <Avatar persona={personas.get(winnerId!)} mood="happy" size={60} />
                  </motion.span>
                )}
                <div className="min-w-0">
                  <span className="text-[12px] font-semibold tracking-[var(--tracking-micro)] text-[var(--ink-3)]">
                    牌局結算
                  </span>
                  <h2
                    id="victory-title"
                    className="heading-balance mt-0.5 text-[22px] font-extrabold tracking-[var(--tracking-cjk-title)] text-[var(--ink-1)]"
                  >
                    {title}
                  </h2>
                </div>
              </div>
              <p id="victory-desc" className="prose-cjk mt-3 text-[13px] text-[var(--ink-2)]">
                {explain}
              </p>

              {/* One rule under the header; rows are separated by space, not lines (design-check 4.2) */}
              <table className="mt-5 w-full text-[13px]">
                <thead>
                  <tr className="border-b border-[var(--border-subtle)] text-[11px] text-[var(--ink-3)]">
                    <th scope="col" className="py-2 pl-2 text-left font-semibold">
                      牌友
                    </th>
                    <th scope="col" className="py-2 pl-3 text-right font-semibold">
                      剩牌
                    </th>
                    <th scope="col" className="py-2 pl-3 text-right font-semibold">
                      本局
                    </th>
                    <th scope="col" className="py-2 pl-3 pr-2 text-right font-semibold">
                      累計
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row, idx) => (
                    <motion.tr
                      key={row.playerId}
                      initial={{ opacity: 0, y: 8 }}
                      animate={{ opacity: 1, y: 0 }}
                      transition={{
                        delay: 0.18 + idx * 0.06,
                        type: 'spring',
                        stiffness: 420,
                        damping: 32,
                      }}
                      className={row.isWinner ? 'bg-[var(--rose-soft)]' : ''}
                    >
                      <td className="rounded-l-[10px] py-1.5 pl-2">
                        <span className="flex min-w-0 items-center gap-2">
                          <Avatar
                            persona={personas.get(row.playerId)}
                            mood={row.isWinner ? 'happy' : 'calm'}
                            size={28}
                          />
                          <span className="truncate font-semibold text-[var(--ink-1)]">
                            {row.name}
                          </span>
                          {row.isWinner && (
                            <span className="shrink-0 text-[12px] font-bold text-[var(--rose-brand)]">
                              勝
                            </span>
                          )}
                        </span>
                      </td>
                      <td className="tabular-nums py-1.5 pl-3 text-right text-[var(--ink-2)]">
                        {row.remainingCount} 張
                      </td>
                      <td
                        className={`tabular-nums py-1.5 pl-3 text-right font-semibold ${
                          row.roundDelta > 0
                            ? 'text-[var(--status-ok)]'
                            : row.roundDelta < 0
                            ? 'text-[var(--status-err)]'
                            : 'text-[var(--ink-2)]'
                        }`}
                      >
                        {row.roundDelta > 0 ? `+${row.roundDelta}` : row.roundDelta}
                      </td>
                      <td className="tabular-nums rounded-r-[10px] py-1.5 pl-3 pr-2 text-right font-bold text-[var(--ink-1)]">
                        {row.totalScore}
                      </td>
                    </motion.tr>
                  ))}
                </tbody>
              </table>

              <div className="mt-6 flex flex-col gap-2.5 sm:flex-row-reverse">
                {isHost ? (
                  <button type="button" onClick={onRematch} className="btn btn-md btn-primary flex-1">
                    同一桌再開一局
                  </button>
                ) : (
                  <p className="flex min-h-[48px] flex-1 items-center justify-center text-[13px] font-medium text-[var(--ink-2)] sm:justify-start">
                    等房主開下一局…
                  </p>
                )}

                <button type="button" onClick={onExit} className="btn btn-md btn-secondary sm:px-5">
                  回大廳
                </button>
              </div>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
