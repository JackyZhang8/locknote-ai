export function createForms({
  $, tr, esc, window
}) {
  var formState = null;

  function closeForm() {
    var previousForm = formState;
    $('formOverlay').classList.remove('show');
    formState = null;
    if (previousForm && previousForm.onCancel) previousForm.onCancel();
  }

  // mode: 'input' (default) | 'select' | 'confirm'
  function openForm(opts) {
    formState = opts;
    $('formConfirm').disabled = false;
    var mode = opts.mode || 'input';
    $('formTitle').textContent = opts.title || '';
    $('formHint').textContent = opts.hint || '';
    $('formHint').classList.toggle('hidden', !opts.hint);
    $('formInputWrap').classList.toggle('hidden', mode !== 'input');
    $('formSelectWrap').classList.toggle('hidden', mode !== 'select');
    $('formError').classList.add('hidden');
    $('formError').textContent = '';
    $('formLabel').textContent = opts.label || '';
    $('formInput').value = opts.value || '';
    $('formInput').placeholder = opts.placeholder || '';
    if (mode === 'select') {
      $('formSelectLabel').textContent = opts.label || '';
      window.LNReactUI.renderRegion($('formSelect'), (opts.options || []).map(function (o) {
        return '<option value="' + esc(o.value) + '">' + esc(o.label) + '</option>';
      }).join(''));
      $('formSelect').value = opts.value || '';
    }
    $('formConfirm').textContent = opts.confirmText || tr('确定');
    $('formConfirm').classList.toggle('danger', !!opts.danger);
    $('formOverlay').classList.add('show');
    setTimeout(function () {
      if (formState !== opts) return;
      if (mode === 'input') { $('formInput').focus(); $('formInput').select(); }
      else if (mode === 'select') $('formSelect').focus();
      else $('formConfirm').focus();
    }, 30);
  }

  function showFormError(msg) {
    $('formError').textContent = msg;
    $('formError').classList.remove('hidden');
  }

  async function submitForm() {
    const form = formState;
    const button = $('formConfirm');
    if (!form || button.disabled) return;
    var mode = form.mode || 'input';
    var value = mode === 'input' ? $('formInput').value.trim()
      : mode === 'select' ? $('formSelect').value : true;
    if (mode === 'input' && !value) { showFormError(tr('名称不能为空')); return; }
    button.disabled = true;
    try {
      await form.onSubmit(value);
    } catch (error) {
      if (formState === form) showFormError(error?.message || tr('操作失败'));
    } finally {
      if (formState === form) button.disabled = false;
    }
  }

  function bindForms() {
    $('formCancel').addEventListener('click', closeForm);
    $('formConfirm').addEventListener('click', submitForm);
    $('formOverlay').addEventListener('click', function (e) {
      if (e.target === $('formOverlay')) closeForm();
    });
    $('formInput').addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); submitForm(); }
    });
    $('formSelect').addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); submitForm(); }
    });
  }

  return { openForm, closeForm, submitForm, bindForms };
}
