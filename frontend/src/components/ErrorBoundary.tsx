import { Component, type ErrorInfo, type ReactNode } from 'react';

export class ErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('Ошибка отображения интерфейса Т-Навигации:', error, info.componentStack);
  }

  render() {
    if (this.state.failed) {
      return (
        <section className="focused-page panel" role="alert">
          <h1>Не удалось открыть этот экран</h1>
          <p className="meta">Попробуйте повторить загрузку или вернитесь на главную страницу.</p>
          <div className="row">
            <button type="button" className="btn auto" onClick={() => this.setState({ failed: false })}>Повторить</button>
            <button type="button" className="ghost" onClick={() => { window.location.assign('/'); }}>На главную</button>
          </div>
        </section>
      );
    }
    return this.props.children;
  }
}
