import React, { useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronUp,
  ClipboardCopy,
  MessageSquareText,
  Paperclip,
  Send,
  Trash2,
} from 'lucide-react';
import type { ReviewComment } from '../../shared/types.js';

interface ReviewTrayProps {
  comments: ReviewComment[];
  generalNote: string;
  onGeneralNoteChange: (note: string) => void;
  canSendMessage: boolean;
  canStageContext: boolean;
  stagedInChat: boolean;
  onStageInChat: () => Promise<void>;
  onClearStagedContext: () => Promise<void>;
  onSubmitReview: () => Promise<void>;
  onCopyMarkdown: () => Promise<void>;
  onJumpToComment: (comment: ReviewComment) => void;
  onDeleteComment: (id: string) => Promise<void>;
  onClearAll: () => Promise<void>;
}

export const ReviewTray: React.FC<ReviewTrayProps> = ({
  comments,
  generalNote,
  onGeneralNoteChange,
  canSendMessage,
  canStageContext,
  stagedInChat,
  onStageInChat,
  onClearStagedContext,
  onSubmitReview,
  onCopyMarkdown,
  onJumpToComment,
  onDeleteComment,
  onClearAll,
}) => {
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [copied, setCopied] = useState(false);

  const fileCount = new Set(comments.map((c) => c.filePath)).size;
  const hasContent = comments.length > 0 || generalNote.trim().length > 0;

  const handleCopy = async () => {
    await onCopyMarkdown();
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  const handleSubmit = async () => {
    if (!hasContent || submitting) return;
    setSubmitting(true);
    try {
      await onSubmitReview();
      setDrawerOpen(false);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <footer className="review-tray">
      {drawerOpen && (
        <div className="review-drawer">
          <div className="drawer-header">
            <span className="drawer-title">
              Accumulated Review ({comments.length} comment{comments.length === 1 ? '' : 's'})
            </span>
            {comments.length > 0 && (
              <button type="button" className="btn-ghost btn-xs danger" onClick={() => void onClearAll()}>
                <Trash2 size={12} />
                Clear all
              </button>
            )}
          </div>

          <div className="drawer-note">
            <textarea
              value={generalNote}
              onChange={(e) => onGeneralNoteChange(e.target.value)}
              placeholder="Optional overall review summary (included when you stage or submit)..."
              rows={2}
            />
          </div>

          <div className="drawer-list">
            {comments.length === 0 ? (
              <div className="tree-empty">
                No line comments yet. Click or drag across line numbers in any file to add one.
              </div>
            ) : (
              comments.map((c) => {
                const range = c.startLine === c.endLine ? `L${c.startLine}` : `L${c.startLine}–L${c.endLine}`;
                return (
                  <div key={c.id} className="drawer-item">
                    <button
                      type="button"
                      className="drawer-item-main"
                      onClick={() => {
                        onJumpToComment(c);
                        setDrawerOpen(false);
                      }}
                    >
                      <div className="drawer-item-meta">
                        <span className="drawer-file">{c.filePath}</span>
                        <span className="comment-range-pill">{range}</span>
                      </div>
                      <div className="drawer-item-body">{c.body}</div>
                    </button>
                    <button
                      type="button"
                      className="icon-btn-tiny danger"
                      title="Delete comment"
                      onClick={() => void onDeleteComment(c.id)}
                    >
                      <Trash2 size={12} />
                    </button>
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}

      <div className="tray-bar">
        <button type="button" className="tray-toggle" onClick={() => setDrawerOpen((v) => !v)}>
          <MessageSquareText size={14} />
          <span>
            {comments.length === 0
              ? 'No comments yet'
              : `${comments.length} comment${comments.length === 1 ? '' : 's'} · ${fileCount} file${fileCount === 1 ? '' : 's'}`}
          </span>
          {drawerOpen ? <ChevronDown size={14} /> : <ChevronUp size={14} />}
        </button>

        <div className="tray-actions">
          {canStageContext && (
            <button
              type="button"
              className={`btn-secondary ${stagedInChat ? 'staged-active' : ''}`}
              disabled={!hasContent && !stagedInChat}
              onClick={() =>
                stagedInChat && !hasContent ? void onClearStagedContext() : void onStageInChat()
              }
              title="Attach accumulated review as a pill in Antigravity's chatbox so you can send it with your own message"
            >
              <Paperclip size={13} />
              <span>{stagedInChat ? 'Update Chatbox Pill' : 'Stage in Chatbox'}</span>
            </button>
          )}

          <button
            type="button"
            className="btn-ghost"
            disabled={!hasContent}
            onClick={() => void handleCopy()}
            title="Copy formatted Markdown review to clipboard"
          >
            {copied ? <Check size={13} /> : <ClipboardCopy size={13} />}
            <span>{copied ? 'Copied' : 'Copy'}</span>
          </button>

          {canSendMessage && (
            <button
              type="button"
              className="btn-primary"
              disabled={!hasContent || submitting}
              onClick={() => void handleSubmit()}
              title="Send all accumulated comments directly into this conversation"
            >
              <Send size={13} />
              <span>{submitting ? 'Submitting...' : 'Submit Review'}</span>
            </button>
          )}
        </div>
      </div>
    </footer>
  );
};
