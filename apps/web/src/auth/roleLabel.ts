import type { User } from '@kenelafia/domain/entities'
import { S } from '@/i18n'

/** i18n role label (SSOT); unknown roles fall back to the raw code. */
export function roleLabel(role: User['role']): string {
  switch (role) {
    case 'ItAdmin':
      return S.settings.usersRoleItAdmin
    case 'Physician':
      return S.settings.usersRolePhysician
    case 'Nurse':
      return S.settings.usersRoleNurse
    case 'Midwife':
      return S.settings.usersRoleMidwife
    case 'MedicalSecretary':
      return S.settings.usersRoleMedicalSecretary
    case 'Cashier':
      return S.settings.usersRoleCashier
    case 'DataEngineer':
      return S.settings.usersRoleDataEngineer
    case 'TechnicalSupport':
      return S.settings.usersRoleTechnicalSupport
    default:
      return role
  }
}
