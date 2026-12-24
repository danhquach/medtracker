import { Button } from '../../components/Button'
import { Notice } from '../../components/layout'
import { NO_CONNECTION } from '../../lib/errorText'

export default function LoadError({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div className="stack">
      <Notice tone="error">
        Couldn't load this. Check your connection and try again.
        {message !== NO_CONNECTION && (
          <>
            <br />
            <span className="muted">{message}</span>
          </>
        )}
      </Notice>
      <Button onClick={onRetry}>
        Retry
      </Button>
    </div>
  )
}
