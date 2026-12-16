// 三国杀国战积分系统 · 认证上下文 + 弹窗系统

import { createContext, useContext, useState, useCallback, useRef, useEffect } from 'react';
import { api, setHouseKey, clearHouseKey, API_ENDPOINTS } from './api';

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [toast, setToast] = useState(null); // { msg, type }
  const [modal, setModal] = useState(null); // { title, body, footer } or null
  const toastTimer = useRef(null);

  // showToast(msg, type)
  const showToast = useCallback((msg, type = '') => {
    if (toastTimer.current) clearTimeout(toastTimer.current);
    setToast({ msg, type });
    toastTimer.current = setTimeout(() => setToast(null), 2500);
  }, []);

  // setModal(title, bodyNode, footerNode)
  const setModalContent = useCallback((title, body, footer = null) => {
    setModal({ title, body, footer });
  }, []);

  // closeModal()
  const closeModal = useCallback(() => {
    setModal(null);
  }, []);

  // confirmAction(message, onConfirm)
  const confirmAction = useCallback((message, onConfirm) => {
    setModal({
      title: '确认操作',
      body: (
        <div style={{ padding: '8px 4px 4px', fontSize: '15px', lineHeight: '1.7', color: 'var(--paper)' }}>
          {message}
        </div>
      ),
      footer: (
        <>
          <button className="btn btn-ghost" onClick={() => setModal(null)}>取消</button>
          <button className="btn btn-primary" onClick={() => { setModal(null); onConfirm(); }}>确定</button>
        </>
      ),
    });
  }, []);

  // authStep(title, onSuccess, onError)
  // 显示密码输入弹窗，验证通过后调用 onSuccess
  const authStep = useCallback((title, onSuccess, onError) => {
    let keyInput = '';
    setModal({
      title,
      body: (
        <div className="form-group">
          <label className="form-label">房主密码</label>
          <input
            type="password"
            className="form-input"
            placeholder="输入房主密码"
            autoFocus
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                keyInput = e.target.value;
                document.getElementById('auth-confirm-btn')?.click();
              }
            }}
            onChange={(e) => { keyInput = e.target.value; }}
          />
        </div>
      ),
      footer: (
        <>
          <button className="btn btn-ghost" onClick={() => setModal(null)}>取消</button>
          <button
            className="btn btn-primary"
            id="auth-confirm-btn"
            onClick={async () => {
              setHouseKey(keyInput);
              try {
                await api(API_ENDPOINTS.AUTH, { method: 'POST', auth: true });
                setModal(null);
                onSuccess();
              } catch {
                showToast('密码错误', 'error');
                clearHouseKey();
                if (onError) onError();
              }
            }}
          >
            确认
          </button>
        </>
      ),
    });
  }, [showToast]);

  // 清理 toast 定时器
  useEffect(() => {
    return () => {
      if (toastTimer.current) clearTimeout(toastTimer.current);
    };
  }, []);

  // 弹窗打开时锁背景滚动。方向键在焦点不落在弹窗内可交互元素时（刚打开、焦点在
  // "亮/存亡"按钮或空白处），会触发 documentElement 的默认滚动，背景跟着跳。
  // 必须连 <html> 一起锁：真正的滚动容器是 documentElement，只锁 body 的话
  // 页面滚动条还在，fixed 遮罩宽度少掉那 15px、右边缘露出一条亮
  // （与 PrizePage 账单弹窗同一套做法）。.modal-body 自身 overflow-y:auto，
  // 内部长列表的滚动不受影响。
  useEffect(() => {
    if (!modal) return;
    const root = document.documentElement;
    const prevBody = document.body.style.overflow;
    const prevRoot = root.style.overflow;
    document.body.style.overflow = 'hidden';
    root.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prevBody;
      root.style.overflow = prevRoot;
    };
  }, [modal]);

  const value = {
    authStep,
    confirmAction,
    showToast,
    setModalContent,
    closeModal,
    modal,
    toast,
  };

  return (
    <AuthContext.Provider value={value}>
      {children}
      {/* Toast 渲染 */}
      {toast && (
        <div className={`toast show ${toast.type}`}>
          {toast.msg}
        </div>
      )}
      {/* Modal 渲染 */}
      {modal && (
        <div className="overlay show" onClick={(e) => { if (e.target === e.currentTarget) setModal(null); }}>
          <div className="modal">
            <div className="modal-header">
              <span className="modal-title">{modal.title}</span>
              <button className="modal-close" onClick={() => setModal(null)}>&times;</button>
            </div>
            <div className="modal-body">
              {modal.body}
            </div>
            {modal.footer && (
              <div className="modal-footer">
                {modal.footer}
              </div>
            )}
          </div>
        </div>
      )}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used within AuthProvider');
  }
  return ctx;
}
