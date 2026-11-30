import React, { useId, useState } from 'react'
import { api } from '../../api'
import { useFormCheck } from '../../hooks/useFormCheck'
import { usePendingAction } from '../../hooks/usePendingAction'
import { readSubmodelTemplateFile, AasFileRefusal } from '../../utils/aasReader'
import { templatesUrl } from '../../routes'
import { plural } from '../../utils/format'
import { SOURCE_FORMAT_LABELS } from '../../utils/siteVocabulary'
import { ActionButton } from '../common/ActionButton'
import { DropZone } from '../common/DropZone'
import { FieldError, fieldErrorProps } from '../common/FieldError'
import { IconUpload } from '../common/Icons'
import { Modal } from '../common/Modal'
import { RequiredMark } from '../common/RequiredMark'

/** The longest text each field takes: site_templates' CHECKs. */
const LIMITS = Object.freeze({ name: 200, number: 100, version: 100 })

/**
 * Why a template the file holds cannot be added, in the words add_site_template() (0353) refuses it with, or
 * null: an id Aber seeds, or one the site added already. `elements` are every template's rows and `siteTemplates`
 * the site's own, as the Templates tab has them.
 */
export function heldProblem(templateId, elements, siteTemplates) {
  const seeded = (elements || []).find(e => e.template_id === templateId && !e.site_template_id)
  if (seeded) return `Aber already holds this template, as ${seeded.template_name} ${seeded.template_version}. The Templates tab lists it.`
  const added = (siteTemplates || []).find(t => t.template_id === templateId)
  if (added) {
    return `This site already added this template, as ${added.name} ${added.version} (on ${String(added.added_at).slice(0, 10)}). Remove it first to add another release of it.`
  }
  return null
}

/**
 * Add Template: read a submodel template from an AAS file, show what it holds before anything is written,
 * name it, and hand its rows to `add_site_template()`, which checks every element again. The file is read by
 * the one AAS reader (utils/aasReader.js) and its template by the reader the seeded templates are generated
 * with (utils/submodelTemplate.js), which refuses a file it does not read with the element it stops at. Import
 * Vocabulary's dialog is the model.
 *
 * The name, IDTA number and version start as the file suggests them. A template Aber seeds, or one the site
 * added already, is said at once. Once the database has stored it the dialog toasts, with a link to the
 * Templates tab, and calls `onAdded({ id, template_id, elements })`. A refusal stays in the dialog, as it was
 * worded.
 */
export function AddTemplateModal({ elements = [], siteTemplates = [], showToast, onAdded, onClose }) {
  const uid = useId()
  const [fileName, setFileName] = useState(null)
  const [reading, setReading] = useState(false)
  const [preview, setPreview] = useState(null)
  const [fileProblem, setFileProblem] = useState(null)
  const [name, setName] = useState('')
  const [number, setNumber] = useState('')
  const [version, setVersion] = useState('')
  const [error, setError] = useState(null)
  const [pending, runAdd] = usePendingAction()

  const choose = async (file) => {
    setFileName(file.name); setReading(true); setPreview(null); setFileProblem(null); setError(null)
    try {
      const read = await readSubmodelTemplateFile(file)
      setPreview(read)
      setName(read.name); setNumber(read.number); setVersion(read.version)
    } catch (err) {
      setFileProblem(err instanceof AasFileRefusal ? err.reason : (err.message || 'The file could not be read.'))
    } finally {
      setReading(false)
    }
  }

  const held = preview ? heldProblem(preview.templateId, elements, siteTemplates) : null
  const top = preview ? preview.rows.filter(r => r.parent_path === null).length : 0

  const check = useFormCheck({
    file: {
      id: `${uid}-file`,
      missing: !preview && (reading ? 'Reading the file…' : 'Choose a file to add.'),
      wrong: fileProblem || held,
    },
    name: { id: `${uid}-name`, missing: !name.trim() && 'Give the template a name.' },
    version: { id: `${uid}-version`, missing: !version.trim() && 'Give its version.' },
  })

  const confirm = () => runAdd(async () => {
    setError(null)
    try {
      const described = {
        template_id: preview.templateId,
        name: name.trim(),
        ...(number.trim() ? { number: number.trim() } : {}),
        version: version.trim(),
        source_format: preview.format,
        sha256: preview.sha256
      }
      const result = await api.addSiteTemplate(described, preview.rows)
      showToast?.(
        `Template '${described.name} ${described.version}' added: ${plural(result.elements, 'element')}`,
        'success', { to: templatesUrl() }
      )
      onAdded(result)
    } catch (err) {
      setError(err.message)
    }
  })

  return (
    <Modal
      title="Add Template"
      icon={<IconUpload size={18} />}
      size="md"
      busy={pending}
      onClose={onClose}
      lead="Read a submodel template from an AAS file and keep it beside the ones Aber seeds. Nothing is written until you add it."
      problem={check.problem}
      error={error}
      dismiss="Cancel"
      footer={
        <ActionButton className="btn btn-primary" pending={pending} pendingLabel="Adding…" onClick={() => check.press(confirm)}>
          Add Template
        </ActionButton>
      }
    >
      <div className="form-group">
        <label className="form-label" id={`${uid}-file-label`} htmlFor={`${uid}-file`}>File <RequiredMark /></label>
        <DropZone
          id={`${uid}-file`}
          labelledBy={`${uid}-file-label`}
          required
          prompt="Drop an AAS file here, or click to choose one"
          hint="An .aasx package, or an AAS JSON or XML environment, up to 25 MB."
          note="It holds one submodel of kind Template. Its IEC CDD and ECLASS texts are left out."
          accept=".aasx,.json,.xml,application/json,text/xml,application/xml"
          kinds="an .aasx, .json or .xml file"
          onFile={choose}
          fileName={fileName}
          busy={reading && 'Reading the file…'}
          error={check.errors.file}
          disabled={pending}
          testId="template-file"
        />
      </div>

      {preview && (
        <div className="form-group site-import-preview" role="group" aria-label="What the File Holds">
          <div className="form-label">What the File Holds</div>
          <dl className="site-import-facts">
            <dt>Format</dt>
            <dd>{SOURCE_FORMAT_LABELS[preview.format] || preview.format}</dd>
            <dt>Template ID</dt>
            <dd className="mono">{preview.templateId}</dd>
            <dt>Elements</dt>
            <dd><strong>{plural(preview.rows.length, 'element')}</strong>, {top} at the top and the rest inside them.</dd>
            <dt>IEC CDD and ECLASS texts</dt>
            <dd>{preview.dictionaryTexts === 0 ? 'None.' : `${preview.dictionaryTexts} left out. The ids stay.`}</dd>
          </dl>
        </div>
      )}

      <div className="form-group">
        <label className="form-label" htmlFor={`${uid}-name`}>Name <RequiredMark /></label>
        <input
          id={`${uid}-name`} className="form-control" value={name} maxLength={LIMITS.name}
          placeholder="Asset Interfaces Description" aria-required="true" disabled={pending}
          onChange={e => setName(e.target.value)}
          {...fieldErrorProps(check.errors.name, `${uid}-name-error`, `${uid}-name-hint`)}
        />
        <div className="form-hint" id={`${uid}-name-hint`}>What the Templates tab and Build Schema from Template call it.</div>
        <FieldError id={`${uid}-name-error`} error={check.errors.name} />
      </div>

      <div className="site-import-standard">
        <div className="form-group">
          <label className="form-label" htmlFor={`${uid}-version`}>Version <RequiredMark /></label>
          <input
            id={`${uid}-version`} className="form-control" value={version} maxLength={LIMITS.version}
            placeholder="1.1.2" aria-required="true" disabled={pending}
            onChange={e => setVersion(e.target.value)}
            {...fieldErrorProps(check.errors.version, `${uid}-version-error`)}
          />
          <FieldError id={`${uid}-version-error`} error={check.errors.version} />
        </div>
        <div className="form-group">
          <label className="form-label" htmlFor={`${uid}-number`}>IDTA Number</label>
          <input
            id={`${uid}-number`} className="form-control" value={number} maxLength={LIMITS.number}
            placeholder="IDTA 02017" disabled={pending}
            onChange={e => setNumber(e.target.value)}
            aria-describedby={`${uid}-number-hint`}
          />
          <div className="form-hint" id={`${uid}-number-hint`}>Leave it empty for a template IDTA did not publish.</div>
        </div>
      </div>
    </Modal>
  )
}
