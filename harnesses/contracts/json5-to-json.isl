domain Json5ConversionAbility {
  version: "1.0.0"

  entity ConversionJob {
    id: UUID [primary, immutable]
    inputValid: Boolean
    outputValidJson: Boolean
    outputCreated: Boolean
    invariants {
      no_overwrite_existing_file
      no_network_access
      read_only_root
    }
  }

  behavior ConvertJson5ToJson {
    input {
      inputPath: String
      outputPath: String
    }
    output {
      success: Boolean
    }
    preconditions {
      input.inputPath != ""
      input.outputPath != ""
    }
    postconditions {
      success implies {
        output_is_strict_json_on_stdout
      }
    }
    invariants {
      strict_json_value_equality
      invalid_input_fails_without_output
      no_overwrite_existing_file
    }
  }
}
