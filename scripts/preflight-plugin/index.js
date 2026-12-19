export const inject = ['commands']

export function apply(context) {
  context.commands.register({
    name: 'choruscheck',
    description: 'Check local Chorus test environment',
    recordInput: false,
    handler: () => {
      console.log('CHORUS_HANDLER_CALLED')
      return { kind: 'success', text: 'CHORUS_COMMAND_OK' }
    }
  })
  console.log('CHORUS_PLUGIN_REGISTERED')
}
