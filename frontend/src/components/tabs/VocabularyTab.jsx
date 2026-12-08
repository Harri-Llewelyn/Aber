import React, { useState, useEffect, useCallback } from 'react'
import { api } from '../../api'
import { requiresRolesTitle } from '../../hooks/usePermissions'
import { PERMISSION_UUIDS } from '../../constants'
import { LoadingState } from '../common/LoadingState'
import { STANDARDS } from '../../utils/standards'
import { VocabularyPanel } from '../common/VocabularyPanel'
import { mtconnectVocabularyTab } from '../common/MTConnectVocabularyPanel'
import { iso22400VocabularyTab } from '../common/ISO22400VocabularyPanel'
import { opcuaVocabularyTab } from '../common/OPCUAVocabularyPanel'
import { ashrae223VocabularyTab } from '../common/ASHRAE223VocabularyPanel'
import { qudtVocabularyTab } from '../common/QUDTVocabularyPanel'
import { qudtHandover } from '../../utils/qudt'
import { vda5050VocabularyTab } from '../common/VDA5050VocabularyPanel'
import { idtaTemplateTab } from '../common/IDTATemplatePanel'
import { ImportedBy, siteVocabularyTab } from '../common/SiteVocabularyPanel'
import { useAccessControl } from '../../hooks/useMayOpenPage'
import { IconTrash } from '../common/Icons'
import { Modal } from '../common/Modal'
import { RecordChip } from '../common/RecordChip'
import { AddTemplateModal } from '../modals/AddTemplateModal'
import { ConfirmModal } from '../modals/ConfirmModal'
import { useDisplayNames } from '../../hooks/useDisplayNames'
import { schemaUrl, templatesUrl } from '../../routes'
import { plural } from '../../utils/format'

/**
 * The standard vocabularies as a page of their own: reference material that is only read, separate
 * from the Metrics page's catalog, which is edited. Clicking an entry opens the Add Metric dialog
 * on the Metrics page: `onUseEntry` hands identifiers over, and MetricsTab, which holds the
 * vocabularies for its type picker, resolves the entry itself, so one place knows how a vocabulary
 * row becomes a metric. The Templates tab starts no metric: a submodel template is looked up, not used to
 * name one, and its Build Schema opens Build Schema from Template on the Schemas page (common/IDTATemplatePanel.jsx). The Imported tab is the exception to "only read": it loads its
 * own rows, and an Administrator imports, removes and shares them (common/SiteVocabularyPanel.jsx), so
 * this page passes it `showToast`, and `userRole`, which decides whether Imported by opens the person.
 * The Templates tab is the other: an Administrator adds a template from a file and removes one the site
 * added, here, and the schema versions are read to say which are built from a template before it is removed.
 */
export function VocabularyTab({ onUseEntry, hasPermission, showToast, userRole = null }) {
  const [vocabulary, setVocabulary] = useState([])
  const [isoVocabulary, setIsoVocabulary] = useState([])
  const [opcuaVocabulary, setOpcuaVocabulary] = useState([])
  const [s223Vocabulary, setS223Vocabulary] = useState([])
  const [qudtKinds, setQudtKinds] = useState([])
  const [vdaVocabulary, setVdaVocabulary] = useState([])
  const [templateElements, setTemplateElements] = useState([])
  const [siteTemplates, setSiteTemplates] = useState([])
  const [templateReleases, setTemplateReleases] = useState([])
  const [schemas, setSchemas] = useState([])
  const [addingTemplate, setAddingTemplate] = useState(false)
  const [removingTemplate, setRemovingTemplate] = useState(null)
  const [catalog, setCatalog] = useState([])
  const [loading, setLoading] = useState(true)
  // Where the Imported tab draws a file's drawer: beside the card, as every page's drawer is.
  const [drawerHost, setDrawerHost] = useState(null)

  useEffect(() => {
    let cancelled = false
    Promise.all([
      api.get('/api/v1/mtconnect-vocabulary'),
      api.get('/api/v1/iso22400-vocabulary'),
      api.get('/api/v1/opcua-vocabulary'),
      api.get('/api/v1/ashrae223-vocabulary'),
      api.get('/api/v1/qudt-quantity-kinds'),
      api.get('/api/v1/vda5050-vocabulary'),
      api.get('/api/v1/idta-template-elements'),
      // The catalog is read only to mark which entries are in use, so a failure there is defaulted
      // rather than blanking the reference; so are the site's templates and the schema versions.
      api.get('/api/v1/metric-catalog').catch(() => []),
      api.get('/api/v1/site-templates').catch(() => []),
      api.get('/api/v1/schemas').catch(() => []),
      api.get('/api/v1/site-template-releases').catch(() => [])
    ])
      .then(([mt, iso, opcua, s223, qudt, vda, templates, cat, site, versions, releases]) => {
        if (cancelled) return
        setVocabulary(mt || [])
        setIsoVocabulary(iso || [])
        setOpcuaVocabulary(opcua || [])
        setS223Vocabulary(s223 || [])
        setQudtKinds(qudt || [])
        setVdaVocabulary(vda || [])
        setTemplateElements(templates || [])
        setSiteTemplates(site || [])
        setSchemas(versions || [])
        setTemplateReleases(releases || [])
        setCatalog(cat || [])
        setLoading(false)
      })
      .catch(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [])

  // The permission Add Metric is gated on: a click lands on that dialog, so offering it to someone
  // who cannot submit it would be a dead end.
  const canUse = !!hasPermission?.(PERMISSION_UUIDS.SCHEMA_MANAGE)

  // Who added each of the site's templates, as the Imported tab names who imported a file.
  const names = useDisplayNames(siteTemplates.map(t => t.added_by))
  const canOpenPeople = useAccessControl(userRole).people
  // After an add or a removal, which has toasted already: a read that fails leaves the list as it was.
  const reloadTemplates = useCallback(() => Promise.all([
    api.get('/api/v1/idta-template-elements'), api.get('/api/v1/site-templates'), api.get('/api/v1/site-template-releases')
  ]).then(([templates, site, releases]) => {
    setTemplateElements(templates || []); setSiteTemplates(site || []); setTemplateReleases(releases || [])
  }, () => {}), [])
  // The versions built from a template the site added keep it. A copy a later release set aside is no
  // version's template: the seeded one is.
  const setAside = (template) => templateElements.some(e => e.template_id === template.template_id && !e.site_template_id)
  const versionsUsing = (template) => (setAside(template) ? [] : schemas.filter(s => s.template_id === template.template_id))
  const removeTemplate = async () => {
    const result = await api.removeSiteTemplate(removingTemplate.id)
    setRemovingTemplate(null)
    reloadTemplates()
    showToast?.(`Template '${result.name} ${result.version}' removed`, 'success', { to: templatesUrl() })
  }

  // `page-fill`: the panel is the page's one card, and its sections scroll inside it.
  return (
    <div className="page-layout page-fill">
      <div className="page-main">
      {loading && <LoadingState label="vocabularies" />}

      {!loading && (
        <VocabularyPanel
          subtitle={<>
            What the standards define, not what devices publish{canUse
              ? '; click an entry to start a catalog metric from it.'
              : `; ${requiresRolesTitle(PERMISSION_UUIDS.SCHEMA_MANAGE)} to start a catalog metric from an entry.`}
          </>}
          canAddMetric={canUse}
          tabs={[
            mtconnectVocabularyTab({
              vocabulary,
              catalog,
              onUseType: canUse
                ? (typeName => onUseEntry?.({ standard: STANDARDS.MTCONNECT, type: typeName }))
                : undefined
            }),
            iso22400VocabularyTab({
              vocabulary: isoVocabulary,
              catalog,
              onUseKpi: canUse
                ? (kpi => onUseEntry?.({ standard: STANDARDS.ISO22400, name: kpi?.name }))
                : undefined
            }),
            opcuaVocabularyTab({
              vocabulary: opcuaVocabulary,
              catalog,
              onUsePoint: canUse
                ? (point => onUseEntry?.({
                    standard: STANDARDS.OPCUA,
                    // Both are needed: opcua_vocabulary is keyed on (companion_spec, name) because
                    // two specifications legitimately define the same browse name.
                    companionSpec: point?.companion_spec,
                    name: point?.name
                  }))
                : undefined
            }),
            ashrae223VocabularyTab({
              vocabulary: s223Vocabulary,
              catalog,
              onUseConcept: canUse
                ? (concept => onUseEntry?.({ standard: STANDARDS.ASHRAE223, name: concept?.name }))
                : undefined
            }),
            qudtVocabularyTab({
              vocabulary: qudtKinds,
              catalog,
              onUseKind: canUse
                ? (kind => onUseEntry?.(qudtHandover(kind)))
                : undefined
            }),
            vda5050VocabularyTab({
              vocabulary: vdaVocabulary,
              catalog,
              onUseField: canUse
                ? (field => onUseEntry?.({ standard: STANDARDS.VDA5050, name: field?.name }))
                : undefined
            }),
            idtaTemplateTab({
              elements: templateElements,
              siteTemplates,
              releases: templateReleases,
              schemas,
              onNotify: showToast,
              deniedTitle: canUse ? null : requiresRolesTitle(PERMISSION_UUIDS.SCHEMA_MANAGE),
              canManage: canUse,
              manageDeniedTitle: requiresRolesTitle(PERMISSION_UUIDS.SCHEMA_MANAGE),
              onAdd: () => setAddingTemplate(true),
              onRemove: setRemovingTemplate,
              addedBy: id => <ImportedBy id={id} name={names.get(id)} linked={canOpenPeople} />
            }),
            siteVocabularyTab({ canManage: canUse, onUseEntry, showToast, drawerHost, userRole })
          ]}
        />
      )}
      </div>
      {/* A box of its own would be a third column; `contents` makes the drawer a flex item of the row. */}
      <div ref={setDrawerHost} style={{ display: 'contents' }} />

      {addingTemplate && (
        <AddTemplateModal
          elements={templateElements}
          siteTemplates={siteTemplates}
          releases={templateReleases}
          showToast={showToast}
          onAdded={() => { setAddingTemplate(false); reloadTemplates() }}
          onClose={() => setAddingTemplate(false)}
        />
      )}

      {removingTemplate && (versionsUsing(removingTemplate).length > 0 ? (
        // Nothing to confirm: the database keeps a template a version is built from, so the dialog says
        // which, each a link to the version.
        <Modal
          title="Remove Template"
          subject={`${removingTemplate.name} ${removingTemplate.version}`}
          icon={<IconTrash size={18} />}
          size="md"
          onClose={() => setRemovingTemplate(null)}
          dismiss="Close"
          lead={<>
            {plural(versionsUsing(removingTemplate).length, 'schema version')} {versionsUsing(removingTemplate).length === 1 ? 'is' : 'are'} built
            from it, so it stays. A template a version is built from is not removed: a published version is
            frozen, and a draft is somebody&apos;s work.
          </>}
        >
          <div className="context-device-list">
            {versionsUsing(removingTemplate).map(s => (
              <RecordChip key={s.schema_uuid} kind="schemas" to={schemaUrl(s.schema_uuid)} name={`${s.lineage_name} v${s.version}`} />
            ))}
          </div>
        </Modal>
      ) : (
        <ConfirmModal
          title="Remove Template"
          subject={`${removingTemplate.name} ${removingTemplate.version}`}
          icon={<IconTrash size={18} />}
          message={<>
            This removes <strong>{removingTemplate.name} {removingTemplate.version}</strong>
            {templateReleases.some(r => r.template_id === removingTemplate.template_id)
              ? ', its elements and its earlier releases' : ' and its elements'} from this site. {setAside(removingTemplate)
              ? 'Aber seeds a template with its id, so nothing uses this copy.'
              : 'No schema version is built from it.'} It can be added again from its file.
          </>}
          confirmLabel="Remove Template"
          pendingLabel="Removing…"
          onConfirm={removeTemplate}
          onCancel={() => setRemovingTemplate(null)}
        />
      ))}
    </div>
  )
}
