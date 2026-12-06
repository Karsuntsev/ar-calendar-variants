const panel = document.querySelector<HTMLElement>('#camera-recovery')
const message = document.querySelector<HTMLElement>('#camera-recovery-message')
const button = document.querySelector<HTMLButtonElement>('#camera-recovery-action')

export function hideCameraRecovery() {
    if (panel) panel.hidden = true
    if (button) button.onclick = null
}

export function showCameraRecovery(
    text: string,
    action: () => void = () => window.location.reload(),
    label = 'Повторить',
) {
    if (!panel || !message || !button) return
    panel.hidden = false
    message.textContent = text
    button.textContent = label
    button.onclick = () => {
        hideCameraRecovery()
        action()
    }
}
