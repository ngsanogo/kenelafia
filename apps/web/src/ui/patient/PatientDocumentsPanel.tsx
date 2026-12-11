import { useState } from 'react'
import { TabPanel, TabStrip } from '@/ui/common/primitives'
import { S } from '@/i18n'
import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import type { SiteSingleton } from '@kenelafia/domain/identity'
import type { Patient } from '@kenelafia/domain/entities'
import { PatientReportsPanel } from '@/ui/reports/PatientReportsPanel'
import { PatientCertificatesPanel } from '@/ui/patient/PatientCertificatesPanel'
import { PatientAttachmentsPanel } from './PatientAttachmentsPanel'

type DocumentSection = 'reports' | 'certificates' | 'files'

/** One chart tab for reports, certificates and attached files. */
export function PatientDocumentsPanel({
  rt,
  site,
  session,
  patient,
  onOpenEncounter,
}: {
  rt: AppRuntime
  site: SiteSingleton
  session: Session
  patient: Patient
  onOpenEncounter: (encounterId: string) => void
}) {
  const [section, setSection] = useState<DocumentSection>('reports')

  return (
    <div className="flex flex-col gap-4">
      <TabStrip
        aria-label={S.patient.documentsNav}
        tabs={[
          { id: 'reports', label: S.patient.tabReports },
          { id: 'certificates', label: S.patient.tabCertificates },
          { id: 'files', label: S.patient.tabAttachments },
        ]}
        selected={section}
        onSelect={setSection}
      />
      <TabPanel tabId="reports" selected={section}>
        <PatientReportsPanel
          rt={rt}
          site={site}
          session={session}
          patientId={patient.id}
          onOpenEncounter={onOpenEncounter}
        />
      </TabPanel>
      <TabPanel tabId="certificates" selected={section}>
        <PatientCertificatesPanel rt={rt} site={site} session={session} patient={patient} />
      </TabPanel>
      <TabPanel tabId="files" selected={section}>
        <PatientAttachmentsPanel rt={rt} session={session} patientId={patient.id} />
      </TabPanel>
    </div>
  )
}
