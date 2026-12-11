import type { FormEvent } from 'react';

interface Props {
  authMode: 'login' | 'register';
  authEmail: string;
  authName: string;
  authPass: string;
  authRole: 'school' | 'spo' | 'parent';
  authError: string | null;
  loading: boolean;
  onSubmit: (event: FormEvent) => void;
  onBack: () => void;
  setAuthMode: (mode: 'login' | 'register') => void;
  setAuthEmail: (email: string) => void;
  setAuthName: (name: string) => void;
  setAuthPass: (password: string) => void;
  setAuthRole: (role: 'school' | 'spo' | 'parent') => void;
}

const ROLE_OPTIONS: readonly ['school' | 'spo' | 'parent', string][] = [
  ['school', 'Школьник'],
  ['spo', 'Студент колледжа'],
  ['parent', 'Родитель'],
];

export function AuthScreen({
  authMode, authEmail, authName, authPass, authRole, authError, loading,
  onSubmit, onBack, setAuthMode, setAuthEmail, setAuthName, setAuthPass, setAuthRole,
}: Props) {
  return (
    <div className="stack" style={{ maxWidth: 540, margin: '24px auto' }}>
      <button type="button" className="back auth-back" onClick={onBack} disabled={loading}>← Назад</button>
      <div className="panel">
        <h1 style={{ marginBottom: 0 }}>{authMode === 'login' ? 'Вход' : 'Регистрация'}</h1>
        <form className="stack" style={{ width: '100%' }} onSubmit={onSubmit}>
          {authMode === 'register' && (
            <>
              <fieldset>
                <legend>Кто вы?</legend>
                <div className="row form-chips" role="group" aria-label="Ваша роль">
                  {ROLE_OPTIONS.map(([val, label]) => (
                    <button
                      key={val}
                      type="button"
                      className={`ghost ${authRole === val ? 'on' : ''}`}
                      aria-pressed={authRole === val}
                      onClick={() => setAuthRole(val)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </fieldset>
              <label>
                Как к вам обращаться
                <input
                  type="text"
                  autoComplete="nickname"
                  required
                  minLength={2}
                  maxLength={40}
                  value={authName}
                  onChange={(e) => setAuthName(e.target.value)}
                  placeholder="Артём"
                />
                <span className="meta">От 2 до 40 символов</span>
              </label>
            </>
          )}
          <label>
            Email
            <input type="email" autoComplete="username" required value={authEmail} onChange={(e) => setAuthEmail(e.target.value)} />
          </label>
          <label>
            Пароль
            <input
              type="password"
              autoComplete={authMode === 'login' ? 'current-password' : 'new-password'}
              required
              minLength={authMode === 'register' ? 8 : undefined}
              value={authPass}
              onChange={(e) => setAuthPass(e.target.value)}
            />
          </label>
          {authError && <p role="alert" className="note bad">{authError}</p>}
          <button className="btn" disabled={loading} type="submit">
            {authMode === 'login' ? 'Войти →' : 'Создать аккаунт →'}
          </button>
        </form>
        <button type="button" className="link" onClick={() => setAuthMode(authMode === 'login' ? 'register' : 'login')}>
          {authMode === 'login' ? 'Нет аккаунта? Зарегистрироваться' : 'Уже есть аккаунт? Войти'}
        </button>
      </div>
      {authMode === 'register' && (
        <p className="note">Аккаунт позволит открывать ваш план, навыки и достижения на любом устройстве.</p>
      )}
    </div>
  );
}
