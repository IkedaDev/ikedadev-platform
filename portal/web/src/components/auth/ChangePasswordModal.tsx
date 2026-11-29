import { AlertTriangle, KeyRound } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { BffApiError, bffClient } from '../../api/bffClient';
import { Button, Input, useToast } from '../../ui';

interface ChangePasswordFormProps {
  mandatory?: boolean;
  onSuccess: () => void;
  onCancel?: () => void;
}

export function ChangePasswordForm({ mandatory, onSuccess, onCancel }: ChangePasswordFormProps) {
  const { toast } = useToast();
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (saving) return;

    if (!currentPassword.trim()) {
      setError('Ingresa tu contraseña actual.');
      return;
    }
    if (newPassword.length < 8) {
      setError('La nueva contraseña debe tener al menos 8 caracteres.');
      return;
    }
    if (newPassword.length > 128) {
      setError('La nueva contraseña no puede superar los 128 caracteres.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setError('La confirmación de contraseña no coincide.');
      return;
    }

    setError(null);
    setSaving(true);
    try {
      await bffClient.changePassword({
        current_password: currentPassword,
        new_password: newPassword,
      });
      toast.success('Contraseña actualizada correctamente.');
      onSuccess();
    } catch (err) {
      if (err instanceof BffApiError) {
        setError(err.message || 'No se pudo actualizar la contraseña.');
      } else {
        setError('Error de conexión al actualizar la contraseña.');
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <form className="stack-md" onSubmit={handleSubmit} noValidate>
      {mandatory && (
        <div className="alert-banner alert-banner-warning" role="status">
          <KeyRound size={17} />
          <div className="alert-banner-body">
            Debes actualizar tu contraseña temporal antes de continuar.
          </div>
        </div>
      )}

      {error && (
        <div className="alert-banner alert-banner-danger" role="alert">
          <AlertTriangle size={17} />
          <div className="alert-banner-body">{error}</div>
        </div>
      )}

      <Input
        label="Contraseña actual"
        type="password"
        autoComplete="current-password"
        value={currentPassword}
        onChange={(e) => setCurrentPassword(e.target.value)}
        disabled={saving}
        required
      />

      <Input
        label="Nueva contraseña"
        type="password"
        autoComplete="new-password"
        hint="Mínimo 8 caracteres."
        value={newPassword}
        onChange={(e) => setNewPassword(e.target.value)}
        disabled={saving}
        required
      />

      <Input
        label="Confirmar nueva contraseña"
        type="password"
        autoComplete="new-password"
        value={confirmPassword}
        onChange={(e) => setConfirmPassword(e.target.value)}
        disabled={saving}
        required
      />

      <div className="row-end row-sm">
        {!mandatory && onCancel && (
          <Button type="button" variant="ghost" onClick={onCancel} disabled={saving}>
            Cancelar
          </Button>
        )}
        <Button type="submit" variant="primary" isLoading={saving} icon={<KeyRound size={15} />}>
          Actualizar contraseña
        </Button>
      </div>
    </form>
  );
}
