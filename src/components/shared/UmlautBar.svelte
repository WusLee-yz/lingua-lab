<script lang="ts">
  import CharInputBar from './CharInputBar.svelte';

  export interface Props {
    onInsert: (char: string) => void;
  }

  let { onInsert }: Props = $props();
</script>

<CharInputBar lang="de" {onInsert} />
